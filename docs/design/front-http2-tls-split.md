<!-- proposal: not built -->
# Design note: HTTP/2 and TLS in the front, the two halves apart, a port that outlives its process

Status: **a proposal, not built.** Nothing on this page exists. It covers row X4 of the 2.0 gap list: three limits 1.x chose on purpose, and what lifting each would cost. The decision asked is at the end.

Every number below was measured for this note on 24 December 2026, with Go 1.27.5 and Bun 1.5.0, on loopback; the probes are small programs, described where their result is used. Numbers from a laptop's loopback rank two code paths; they are not throughput claims.

## What 1.x does, and why

**One clear-text HTTP/1.1 listener.** `newServer` builds an `http.Server` with an address, a handler and four timeouts, and nothing else: no `TLSConfig`, no `Protocols` (`borgo.go:487-494`). The public listener is `net.Listen("tcp", …)` and `Serve(ln)` (`borgo.go:806`, `borgo.go:988`), so the server speaks HTTP/1.1 in the clear. The reason is stated as a trade: "No HTTP/2, no TLS. Both are the reverse proxy's job. That is a deliberate simplification and it means borgo alone, on port 3000, is not a complete edge" (`docs/performance.md:275`). `borgo deploy init caddy|nginx` writes that proxy.

**The two halves on one machine.** The render service binds `127.0.0.1` when it is a render service (`packages/borgo/src/server.ts:630`), and answers only requests that carry the key `borgo start` mints per boot (`front.go:79-89`, `packages/borgo/src/util.ts:798`). That is "the property that lets it skip verifying anything for itself; reaching it from another container would mean a key on the wire, a listener on a routable address, and a deployment shape that has been neither designed nor tested" (`docs/deploy.md:59`). The front also hands the render service the visitor's verified session in a header (`front.go:50`, `front.go:948`): on loopback that is a fact passed between two processes; on a network it is a credential in transit.

**One process per port.** "Neither listener is bound with port reuse, so you cannot run two borgo apps behind one port. Scale horizontally with several instances behind your reverse proxy, each with its own port" (`docs/architecture.md:350`). The front is one Go process that already uses every core; the page cache, the relay, the event hubs and the limits are that process's own (`docs/deploy.md:61`).

The three limits lean on one assumption: **there is a reverse proxy in front.** It terminates TLS, speaks HTTP/2 to browsers, and is where a second instance is added. Lifting the first limit removes the proxy, which is what makes the third one matter: without a proxy, a restart is a closed port.

## What would change for an app author

Nothing in the app's code. Three things an operator may now write, each off unless written:

```sh
# 1. the front answers https itself, HTTP/1.1 and HTTP/2 on one port
BORGO_TLS_CERT=/etc/borgo/fullchain.pem
BORGO_TLS_KEY=/etc/borgo/privkey.pem
PORT=443

# 2. the two halves as two containers of one pod or one compose project,
#    joined by a directory both mount
borgo start --front    # the Go front:        BORGO_LINK_DIR=/run/borgo
borgo start --render   # the render service:  BORGO_LINK_DIR=/run/borgo

# 3. a restart that refuses no connection: the socket is systemd's, not the process's
#    borgo.socket:  ListenStream=443
#    borgo.service: ExecStart=/usr/bin/borgo start
```

```yaml
# docker-compose.yml, the split
services:
  front:
    image: app-front          # the Go binary and public/, no Bun in it
    command: borgo-front
    environment: { BORGO_LINK_DIR: /run/borgo, BORGO_INTERNAL_KEY_FILE: /run/secrets/borgo_key }
    volumes: [link:/run/borgo]
    ports: ["127.0.0.1:3000:3000"]
  render:
    image: app-render         # Bun and the build, no Go in it
    command: borgo start --render
    environment: { BORGO_LINK_DIR: /run/borgo, BORGO_INTERNAL_KEY_FILE: /run/secrets/borgo_key }
    volumes: [link:/run/borgo]
volumes:
  link: { driver_opts: { type: tmpfs, device: tmpfs } }
```

## Options

### A (recommended): TLS and HTTP/2 from certificate files; the split over unix sockets on a shared directory; an inherited listening socket for restarts; no port reuse

**TLS and HTTP/2.** With `BORGO_TLS_CERT` and `BORGO_TLS_KEY` set, the public listener is served with `ServeTLS` and `Protocols` set to HTTP/1.1 and HTTP/2. Go's standard library has both; no dependency is added. The certificate is read through `tls.Config.GetCertificate`, which re-reads the two files when their modification time changes, so a renewal by certbot or acme.sh is picked up with no restart. TLS 1.2 is the floor. With the two variables unset, `newServer` is the code it is today.

What was checked:

- **WebSockets keep working, on the same port.** A Go handler cannot hijack an HTTP/2 stream ("HTTP/2 connections intentionally do not", `net/http/server.go:183-186` of Go 1.27.5), and the relay's handshake is a hijack (`websocket_conn.go:138`). Go's server does not advertise WebSocket-over-HTTP/2 either: extended CONNECT is off unless `GODEBUG=http2xconnect=1` (`net/http/internal/http2/http2.go:41-61`; golang/go#71128, closed January 2025). So a browser opens the socket as HTTP/1.1 on a connection of its own. Probe: a TLS server with both protocols on one port, loaded in Chromium 161, Firefox 162 and WebKit 27.2 — each fetched the page over HTTP/2 and opened `wss://` over HTTP/1.1, where the hijack succeeded. `/ws` is therefore unchanged: same code, same limits.
- **Everything else the front asks of a connection works per stream.** Through a wrapper with only `Unwrap`, as borgo's are, `ResponseController.SetReadDeadline`, `SetWriteDeadline`, `Flush` and `EnableFullDuplex` all return `nil` on HTTP/2, over TLS and in the clear. The progress deadlines of `front_deadlines.go` and `borgo.SSE` keep their meaning.
- **The scheme is already read from the connection.** `schemeOf` and `requestScheme` answer `https` when `r.TLS != nil` before they look at any header (`front.go:1217`, `front.go:1237`), so the websocket origin check, the CSRF origin rule, the page cache key and `Strict-Transport-Security` need no change.
- **An event stream stops costing a connection.** Over HTTP/1.1 each `EventSource` holds one of the browser's few connections to the origin; the HTML standard warns of exactly this (§9.2.7, "Clients that support HTTP's per-server connection limitation might run into trouble when opening multiple pages from a site", https://html.spec.whatwg.org/multipage/server-sent-events.html, read 24 December 2026). Over HTTP/2 a stream is a stream.

**The split.** `BORGO_LINK_DIR` names a directory. The render service listens on `<dir>/render.sock`, the front's internal listener on `<dir>/api.sock`, both created mode `0600` in a directory the two containers mount and nothing else does. `BORGO_RENDER_URL` and `API_URL` become `unix:` addresses; the front's transport and Bun's `fetch` dial them. Nothing listens on a routable address, and the boot key and the session header never cross a network: the property `docs/deploy.md:59` protects is kept, moved from "loopback" to "a directory only these two can open". The key is still required and still checked — it is now the operator's, from a secret file, the same in both containers, instead of minted by `borgo start`.

Checked: `Bun.serve({ unix })` and `fetch(url, { unix })` work in Bun 1.5.0 (on Windows too), and Bun documents the option (https://bun.com/docs/runtime/http/server, read 24 December 2026). The link is no slower: Go asking Bun for an 8 KiB answer, 32 at once, measured 22,900 requests a second over the unix socket against 16,600–19,100 over `127.0.0.1` (one Windows machine; the order is what matters).

`borgo start --front` and `--render` each run one half and refuse to start without the directory and the key. Supervision becomes the orchestrator's: each container exits on its own failure. The front already leaves when the render service stays down (`BORGO_RENDER_DOWN_EXIT`, `limits.go:377`); the render service gains the mirror image for the front's socket.

**A restart that refuses nobody, instead of several processes per port.** The front accepts a listening socket it did not open: when `LISTEN_FDS` is set (systemd's socket activation protocol; the file descriptor is 3), it serves on that instead of calling `net.Listen`. The socket belongs to systemd and stays open across the restart; connections that arrive while no process is up wait in its queue. On shutdown the front closes its copy of the listener, waits 100 ms, then calls `Shutdown`.

Measured on Linux 6.18, 64 clients opening a new connection for every request, a server shut down and its successor started 300 ms later on the same inherited socket:

| How the old process leaves | Requests in the window | Failed | Slowest |
| --- | --- | --- | --- |
| `Shutdown` at once | 7,000–13,000 | 1–7 per restart | 0.33–0.36 s |
| listener closed, 100 ms, then `Shutdown` (5 runs) | 16,000–21,000 | **0 in every run** | 0.41–0.43 s |

The failures of the first row are net/http's own: a connection accepted just before `Shutdown` whose request is read just after it is closed unanswered (`net/http/server.go:2084`). They happen today behind a proxy too, which is why the 100 ms is worth having whether or not this proposal is taken.

Port reuse (`SO_REUSEPORT`) was measured as the alternative and is not recommended: see option C.

**Cost.** About 250 lines of Go for TLS (the certificate loader, the two variables, the `Protocols` and `HTTP2Config`), 200 for the link (unix listeners and dialers on both sides, the two flags of `borgo start`, the secret file), 60 for the inherited socket and the shutdown order; with tests and docs, a week and a half. No new dependency. `borgo deploy init` gains two targets (`tls`, `split`) and a `borgo.socket` unit beside the systemd one.

**Performance, and what stays equal.** With none of the new variables set, the server is constructed by the same lines as today and no request takes a new branch; the gate is the existing bench (`bun run bench`, the `go test -bench` set of `static_perf_test.go` and `ws_push_bench_test.go`) run before and after, with the 1.7 numbers as the bar. HTTP/2 itself is not free in Go, and the note should not pretend otherwise: 1 KiB answers, 32 at once, measured 9,500–11,800 requests a second on one HTTP/2 connection against 11,800–17,400 on 32 HTTP/1.1 connections over TLS; a 256 MiB download ran at 189 MiB/s over HTTP/2 against 555 MiB/s over HTTP/1.1 with TLS. What HTTP/2 buys is on the browser's side of a real network — one connection, one handshake, compressed headers, no queue behind six connections — and is measured there: the Lighthouse and WebPageTest runs of the site round, borgo on 443 against borgo behind Caddy.

**Security surface, and how it is closed.**

- *A TLS stack on the public port.* Go's `crypto/tls`, with its defaults and a 1.2 floor; no cipher list of borgo's own to get wrong. The key file is refused at boot when it is readable by group or others.
- *HTTP/2's own attacks* — stream floods and rapid reset, header-compression bombs, endless CONTINUATION frames, slow readers holding windows. Closed by the standard library's limits, set explicitly rather than left to defaults: `HTTP2Config.MaxConcurrentStreams` at 100, `PingTimeout` set, and `BORGO_MAX_INFLIGHT`, `BORGO_MAX_BODIES_PER_CLIENT` and the per-client caps counted per request, which is per stream. Each is in the attack list below.
- *Unencrypted HTTP/2 (h2c) is not enabled.* It adds a second parser to the clear-text port for no browser's benefit.
- *The link directory.* Anyone who can open the two sockets can ask the render service for any page with any session. Closed by the mode, by a boot refusal when the directory is writable by others, and by the key, which is still checked on every request.
- *An operator-held key* can be weak or reused. The 32-byte floor stays (`front.go:61`), and both halves log the key's fingerprint at boot — first eight hex digits of its SHA-256 — so a mismatch is read off two log lines.

**Operations.** Metrics: `borgo_tls_handshakes_total`, `borgo_tls_handshake_errors_total{reason}`, `borgo_tls_cert_not_after_seconds`, `borgo_http_requests_total` gains a `proto` label (`1.1`, `2`); the access log gains the protocol. `/readyz` answers not-ready from 14 days before the certificate ends only if `BORGO_TLS_EXPIRY_READY=1`; by default it is a metric and a daily log line. In the split, the render container's `/metrics` do not exist today and still do not: the front reports the link (`borgo_render_link_errors_total`). Failure modes: a certificate that fails to parse at reload keeps the one in memory and says so once a minute; a missing socket file is the render service down, which the front already handles (`limits.go:392`).

**What breaks from 1.x.** Nothing, when unused. Upgrading line: *"The front can answer https and HTTP/2 itself (`BORGO_TLS_CERT`, `BORGO_TLS_KEY`), run apart from the render service in a second container (`BORGO_LINK_DIR`), and be restarted on a socket systemd holds. All three are off unless set; a deployment behind Caddy or nginx changes nothing."*

### B: A plus certificates obtained by the front itself (ACME)

As A, and `BORGO_TLS_DOMAINS=example.com,www.example.com` makes the front order and renew its certificates. This is what makes "borgo alone on 443" a one-line deployment.

It costs a dependency — the standard library has no ACME client; the maintained one is `golang.org/x/crypto/acme/autocert` (from memory, unverified: confirm the package and its maintenance state before choosing this) — a place to keep the account key and the certificates that survives a restart and is shared between instances, a listener on port 80 for the challenge, and a new way to be down: an order that fails is an outage borgo caused. Rate limits of the certificate authority become borgo's problem to explain. **Unknown that decides it:** whether the storage and the port-80 listener can be made to fit a mirror and more than one instance without a shared store. The experiment: a spike with `autocert` and its directory cache on two instances behind one name, counting orders.

### C: several processes on one port (`SO_REUSEPORT`)

`BORGO_REUSE_PORT=1` binds the public listener with port reuse, Linux and the BSDs only, so a second `borgo start` on the same port shares it. Linux requires the same effective user for every binder and spreads new connections over them (socket(7), https://man7.org/linux/man-pages/man7/socket.7.html, read 24 December 2026).

Measured, two servers on one port, 64 clients opening a connection per request: connections split evenly (3,476 and 3,479; 5,495 and 5,626), and when one server shut down, **2 to 25 requests failed in each of four runs**, with `connection reset by peer` among the errors — connections the kernel had queued on the listener that closed. So it is not a clean restart. As a way to scale it is worse than what exists: each process has its own page cache, relay, hubs and limits (`docs/more-than-one-instance.md`), a visitor's requests land on whichever process the kernel picks, and so does the scrape of `/metrics`, which would report a random half of the traffic unless every process also gets an address of its own for monitors. The Go front already uses every core, so there is no throughput to gain. On Windows the option exists with another meaning (Bun 1.5.0 bound a second listener on the same port without error), which is a development-machine trap.

### D: stay as 1.x

Keep the proxy. Costs nothing, and remains the right deployment wherever a proxy is already there for other reasons.

## What the recommended option does not do

- No ACME: a certificate is a pair of files somebody else renews.
- No HTTP/3, no h2c, no WebSocket over HTTP/2.
- No split across hosts or across a network: the link is a directory, so two containers that can share one. A render service in another region is still [a mirror](../mirror.md)'s job, by another route.
- No HTTP/2 between the front and the render service.
- Two borgo apps on one port stay a proxy's job, or [`sites.ts`](../sites.md)'s.
- It does not make the proxy wrong: the body cap, other apps on the same address and a managed certificate remain reasons to keep one.

## Test plan

- Go: the TLS listener with both protocols; a certificate swapped on disk is served on the next handshake and a broken one is not; the key file's mode; every existing front test run a second time over TLS and HTTP/2 (`front_test.go`'s table gains a transport axis); `/ws` handshake over a TLS port; `borgo.SSE` over HTTP/2 with the write deadline moving.
- Link: both halves on sockets in a temporary directory — every test of `loader_hop_test.go` and the internal-key tests on the unix transport; the directory writable by others refuses the boot; the wrong key is `403` and logged.
- Restart: the probe above as a test, Linux only — an inherited socket, a shutdown, a successor, zero failed requests.
- Playwright: the example app on `https://127.0.0.1` with a test certificate, Chromium, Firefox and WebKit — navigation, an action, a subscription, an event stream.
- Bench: the 1.7 baseline with nothing set (the gate), then the same over TLS, recorded in `bench/results`.

## Attack list for the security round

1. HTTP/2 rapid reset (open and cancel streams in a loop) and a `SETTINGS`/`PING` flood: memory and CPU of the front, and whether `BORGO_MAX_INFLIGHT` is reached or bypassed.
2. HPACK: a header block that expands past `BORGO_MAX_URL` and the header limit; CONTINUATION frames without end.
3. Stream windows held at zero on many streams of one connection: do the progress deadlines cut each stream?
4. Request smuggling across the protocol change: an HTTP/2 request with `transfer-encoding`, with a `content-length` that disagrees, with a `:authority` that differs from `host`, forwarded to the render service over HTTP/1.1.
5. `Host`/`:authority` and the hosts table of `redirects.ts` and `sites.ts`; SNI naming one site and `:authority` another.
6. TLS: a downgrade to 1.1, renegotiation, a client that stalls mid-handshake at volume (the handshake deadline), a certificate file replaced by a symlink.
7. The internal headers (`X-Borgo-Internal`, `X-Borgo-Session`, `X-Borgo-Peer`) sent by a client as HTTP/2 headers, in upper and lower case: still stripped (`front.go:434`)?
8. The link: a third container mounting the volume; a socket file replaced while the front runs; the render socket reached without the key; the key read from another process's environment.
9. The inherited socket: a second process started on the same descriptors by mistake; `LISTEN_PID` naming another process.

## Size and dependencies

**Medium.** No dependency on the new renderer or on packages. The link touches `borgo start`, which the reload proposal ([routes without a restart](reload-without-restart.md)) also changes: build them in that order or together. Option B alone would make it large.

## The decision

Which of these does 2.0 build: **A** (TLS and HTTP/2 from certificate files, the split over a shared directory, restart on an inherited socket, no port reuse), **B** (A, plus the front obtaining its own certificates, after the spike), **C** (A, plus `SO_REUSEPORT` despite the measured resets), or **D** (none: the proxy stays the answer)? A's three parts are independent and can also be taken one by one.

## Built, and what differs from the proposal

Option A was chosen and built on `2.0/front-net`, in the order above: TLS and HTTP/2 (`tls.go`), the link (`link.go`, `packages/borgo/src/link.ts`), the handed socket (`inherit.go`). The first line of this file stays, because not everything the note names exists:

- **Built after the rest:** `borgo deploy init socket`, which writes `borgo.socket`, and a `borgo.service` that needs it and starts borgo itself (the unit as it was started `bun run start`, under which the socket is refused); neither has been through `systemd-analyze` or a real activation yet. Then the two targets the note names: `borgo deploy init split` writes `docker-compose.split.yml` - both halves from the one image the scaffolded `Dockerfile` builds, since no second `Dockerfile` exists - and `borgo deploy init tls` writes `borgo-tls.conf`, a drop-in for the unit and not a file of its own kind as the note had it. Their tests parse what is written; neither file has been through `docker compose config`, `systemd-analyze verify` or a real start, which the machine this was built on could not run.
- **Not built:** two smaller images for the split (a front without Bun, a render image without Go), which `docs/deploy.md` describes and leaves to the operator; the transport axis on `front_test.go`'s table (the TLS tests drive the whole front over both protocols instead, in `tls_test.go`); the Playwright run over https; the bench gate and the TLS numbers in `bench/results`.
- **Named here and read by no code, on purpose:** `BORGO_TLS_DOMAINS` (option B) and `BORGO_REUSE_PORT` (option C), which were not chosen.

What was decided where the note left a choice, each the more cautious of the two:

- **TLS.** `SESSION_SECURE=0` beside the certificate is refused (`BORGO_E3113`), not overridden. A certificate that loads and has already ended is served at boot with a warning, and refused at reload while the one in memory is still good. The files are looked at once a second at most, by size and modification time of what a symlink points to. The key file's mode is not checked on Windows. The `proto` label and the access log's `proto` appear only with TLS on, so the series of every other deployment keep their names. TLS is applied to an api served alone and to a mirror as well, never to the loopback port of `borgo export`. Nothing redirects port 80.
- **HTTP/2 settings beyond the two the note names:** frames of 16 KiB and a header table of 4 KiB (the protocol's defaults, said explicitly), a ping after 30 s answered within 15 s, a write that makes no progress for 30 s. The headers of one request are capped at 64 KiB for both protocols on a TLS port, where `net/http`'s 1 MiB would be allowed to each of a hundred streams; a plain port keeps 1 MiB. No variable.
- **The link.** Refused on Windows (a mode means nothing there) and under `borgo dev`. The directory may be readable by others and not writable (`0755` passes, `0775` does not). The sockets are bound under a umask of `0177`, so there is no moment in which they are open to others. A unix connection has no peer address, so the internal listener reports `127.0.0.1` for it, which is what every handler behind it has always seen. The render service is a host name to the rest of the front (`<hash>.sock.borgo.invalid`) and the api is one to the render service (`api.sock.borgo.invalid`), resolved by the dialer and by a wrapped `fetch` and never by DNS; the front's transport is exempted from `HTTP_PROXY` for it. The key file's mode is not checked (a container secret is world-readable inside its container). The same key in `BORGO_INTERNAL_KEY` and in the file is accepted; two different ones are refused. `BORGO_RENDER_PROCESSES` above 1 is refused beside the directory. The render half's exit for a front that is down has a variable the note did not name, `BORGO_FRONT_DOWN_EXIT`, off unless set, as `BORGO_RENDER_DOWN_EXIT` is.
- **The handed socket.** `LISTEN_PID` must name this process or an ancestor of it (read from `/proc`), because under `ExecStart=borgo start` systemd names the Bun process and the Go front is its child; `borgo start` passes descriptor 3 on. A mismatch refuses the startup, where `sd_listen_fds` would ignore the socket and a port would be opened beside it. Exactly one socket, tcp only. The close-then-wait order is applied on a handed socket only: on a socket of the process's own, closing the listener early refuses the connections that would otherwise have been accepted.
- **Found on the way, and changed:** on the plain port the HTTP/2 preface (`PRI * HTTP/2.0`) is read by `net/http` as an HTTP/1 request with the method `PRI`, as in 1.x, where it was routed as any request is - to the render service, as the path `*`. Since 2.0 the front answers it `400` itself, with `Connection: close`, and no HTTP/2 frame is ever sent; `CONNECT` and a request-target of `*` get the same answer on every port.

## Owed runs

Two tests of the block cannot run under a plain `go test`, and say so when they are skipped or cut short. Both were run on Linux (WSL 2, kernel 6.18, Go 1.27.5) on 26 December 2026 and passed. Nothing runs them again by itself: a change to `inherit*.go` or `link*.go` owes them again.

**A socket on descriptor 3.** `TestServeTakesTheSocketItWasHanded` needs a listening socket where systemd would put one, and descriptor 3 of a test process is the test runner's. The test binary is started by a wrapper that binds a loopback socket, puts it on 3 and execs:

```sh
go test -c -race -o borgo.test .
BORGO_TEST_FD3=1 python3 -c 'import os,socket,sys
s=socket.socket(); s.bind(("127.0.0.1",0)); s.listen(128); s.set_inheritable(True)
s.fileno()==3 or os.dup2(s.fileno(),3)
os.execv(sys.argv[1],sys.argv[1:])' ./borgo.test -test.v -test.run '^(TestServeTakesTheSocketItWasHanded|TestARestartOnAHandedSocketRefusesNobody|TestADescriptorThatIsNoListeningSocketIsRefused)$'
```

**A directory of another user's.** `TestASocketInADirectoryOpenToOthersIsRefusedByURL` gives its directory to uid 12345, which only root can: as anybody else it logs `not root` and stops before that half. The same binary, as root:

```sh
sudo ./borgo.test -test.v -test.run '^TestASocketInADirectoryOpenToOthersIsRefusedByURL$'
```

Beside the two, what no test runs and was done by hand the same day: the units of `deploy init socket` and `deploy init tls` under a real systemd (h2 negotiated, plain http on the TLS port answered `400`, `PRI *`, `GET *` and `CONNECT` answered `400`, a key of mode `0640` refused, port 443 opened by `www-data` through the one capability), and the two containers of `deploy init split` under Docker (no TCP listener in the render container, the sockets `0600` in a directory `0700`, a socket file left by a killed half replaced, either half started first, https at the front).
