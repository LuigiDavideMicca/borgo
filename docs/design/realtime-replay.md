# Design note: realtime that can be resumed — order, replay, and how durable

Status: **option A is built**, for 2.0 (`ws_keep.go`, `sse_keep.go`, `client-api.ts`, `shared-socket.ts`; documented in [realtime](../realtime.md#a-topic-that-can-be-resumed)). It covers row X1 of the 2.0 gap list. The text of option A below is what was built; where the build differs from what was first proposed, a line beginning "As built" says how and why. B, C and D are kept as they were considered.

## What 1.x does, and why

"The relay is not a message broker. There is no durability, no replay, no delivery guarantee and no ordering guarantee across topics. A subscriber that was offline missed what happened. If a client must not miss an event, give it a way to re-fetch state on reconnect" (`docs/realtime.md` of 1.7, under "Honest limits").

In the code:

- **An event exists for the length of one loop.** `Push` encodes the event and hands it to `publish`, which takes the relay's mutex and offers the one shared frame to the send queue of every socket that holds the topic (`push.go:29-46`, `ws_relay.go:523-549`). Nothing is kept afterwards: a topic nobody holds "is delivered to nobody" (`push.go:22`).
- **The envelope has no position.** It is `{"topic":…,"event":…,"data":…}` (`ws_relay.go:121-129`), so a browser cannot tell that it missed one, or received one twice.
- **A slow subscriber is dropped, by design.** A socket with more than 4 MiB or 16,384 frames unread is closed with "reconnect" (`websocket_conn.go:50-51`, `:199-213`). It dials again and joins the present; what it had not read is gone.
- **The client is told when to distrust the gap, and nothing more.** `onOpen({ reconnected: true })` "is the moment to ask for what was missed" (`docs/realtime.md:274`, `packages/borgo/src/client-api.ts:22-31`).
- **An event stream is the same.** `sseFrame` writes `event:` and `data:` and no `id:` (`sse.go:404-417`), so the browser's own resume mechanism has nothing to resume from.
- **Everything is per process.** With several instances an app brings a bus through `FanOut` and `Deliver` (`fanout.go`), and each instance still knows only its own sockets.

Why: a relay that keeps nothing cannot grow, cannot leak yesterday's message to today's member, and has nothing to configure. "Refetch on reconnect" is always correct, and the database is the truth anyway. Phoenix says the same of its channels ("Phoenix uses an at-most-once strategy when sending messages to clients… If our application needs stronger guarantees around message delivery, we'll need to write that code ourselves", https://phoenix.hexdocs.pm/channels.html, read 24 December 2026).

What it costs an app: every reconnect — a phone leaving a tunnel, a laptop lid — is a full refetch of whatever the page shows, and every app writes the same three things by hand: a sequence number in its own events, a "since" endpoint, and the de-duplication between the refetch and the live events that arrive during it. Within one process and one topic the order is in fact already total (one mutex, one queue per socket); it is just not stated, numbered, or checkable.

## What would change for an app author

In Go, one declaration; `Push` is unchanged:

```go no-check
func init() {
	// the last 256 events of each room, for ten minutes after the last one
	borgo.Keep("room:*", borgo.KeepOptions{Events: 256, For: 10 * time.Minute})
}

func send(w http.ResponseWriter, r *http.Request) {
	// ...store the message...
	borgo.Push("room:"+room, "message", msg) // as today
}
```

In the browser, one option; the callback is unchanged:

```ts no-check
subscribe("room:42", (event, data) => append(data), {
  resume: true,
  onOpen({ reconnected, recovered }) {
    // recovered: every event since the last one seen was just delivered, in order.
    // not recovered: too long ago, or the server restarted - ask for the state, as today.
    if (reconnected && !recovered) refetch();
  },
});
```

For an event stream, nothing in the browser at all — `EventSource` resumes by itself:

```go no-check
var feed = borgo.NewSSEHub()

func init() { feed.Keep(borgo.KeepOptions{Events: 256, For: 10 * time.Minute}) }
```

What the app is promised on a kept topic, in one sentence: **between two `onOpen`s, every event arrives once, in the order `Push` was called; at each `onOpen`, `recovered` says whether that also holds across the gap.**

## Options

### A (recommended): a numbered, bounded history per kept topic, in the process; resume by position

This is the model Centrifugo documents as history and recovery — a stream position made of an `offset` ("an incremental `uint64` stamped on each publication") and an `epoch` identifying this particular stream; the client "sends back the last seen `epoch` and `offset`"; recovery is whole or not at all ("never delivers a *partial* recovery"); and history is "a bounded cache of the most recent messages", with the app told to "load full state from its own database" when recovery fails (https://centrifugal.dev/docs/server/history_and_recovery, read 24 December 2026).

**How it works.**

- *Order.* A kept topic has a counter. `publish` already holds the relay's mutex when it queues the frame; the counter is incremented there, so the number is the order. The envelope of a kept topic gains it: `{"topic":"room:42","event":"message","seq":1841,"data":…}`.
- *History.* The same frame — the bytes every subscriber is sent, already shared — is also put in the topic's ring. The ring is bounded three ways: `Events`, bytes per topic (1 MiB unless set, 2 MiB at most), and `BORGO_REALTIME_KEEP_BYTES` for the process (64 MiB unless set). An event is kept for `For`; a topic nobody holds whose last event is older than `For` is dropped, counter included.
  As built: a fourth bound, `BORGO_REALTIME_KEEP_TOPICS` (10,000 unless set), since an empty history still has a name and a client can write names. A topic a socket holds keeps its counter however quiet - dropped, its numbers would start again under a live subscriber - so those are bounded by the sockets. An event larger than its topic may keep is delivered and numbered and empties the history. `Events` goes to 8192 and `Bytes` to 2 MiB, half of one socket's queue, because a whole history is replayed to one socket.
  As built after the security review (M2): the bound is of the histories nobody holds, not of all of them. Counted together, as many held histories as the bound - 313 sockets asking for 32 names each, or an app with 10,000 kept topics in use - dropped every unheld history at each new one, which are exactly those a disconnected reader comes back for.
- *Epoch.* Each topic history has a random epoch, made when the history is made. A restart, or a topic dropped and born again, is a new epoch: an old position can never be mistaken for a new one.
- *Join.* On a kept topic the relay's first word to a socket that asks to resume names where it stands: `{"topic":"room:42","event":"__joined","data":{"epoch":"k3…","seq":1841,"resume":"<token>","recovered":false}}`.
  As built: only a socket whose handshake carries `resume=` is told, so a subscription that does not ask is sent nothing it was not sent in 1.x. Asked of a topic nothing keeps, the word is `{"recovered":false}` alone: the client waits for the word before it says it is open. `__joined` is the relay's own name from here on - `Push` of it is an error, a browser's publish of it is dropped - which is the one thing that breaks from 1.x.
  As built after the security review (M2): a topic nobody wrote to is answered `{"recovered":false}` as well, and is given no history by being asked for - a handshake names 32 topics, and each name was a history its socket held. The first event makes the history, and the sockets that had asked are sent the word then, ahead of that event, so what a later resume is given does not change. The client takes a word after the first only when it holds no position.
- *Resume.* A `resume: true` subscription that dials again adds its position and token to the handshake (`&resume=<entry>,…`, one entry for each topic in the topics' order: `-` does not ask, `0` asks with no position, `<seq>.<token>` has one). The topic is judged by `CanSubscribe` with the session of that moment, as every handshake is. Then, under the mutex: if the epoch matches, the token is valid, and every event after the position is still in the ring, they are queued in order ahead of anything live, and `__joined` says `"recovered":true`; otherwise nothing is replayed and it says `false`. Never part of the gap.
  As built: the replays of one handshake are bounded together, 2 MiB and 8192 events whatever its topics - half of what a socket may have unread, so a replay is never what closes the socket that asked. A topic past the bound is not recovered (`too_large`).
  As built after the security review (L8), what a handshake does under the relay's lock is less, and what a reader can ask of it in a minute is bounded:
  - The bytes of a gap are read from two running sums - each kept event carries the bytes kept before it - where they were counted frame by frame, and the frames are tested first: 32 topics of 8192 events cost 32 subtractions, where they cost 262,144 additions to be refused. A place in a ring is 40 bytes for it, where it was 32.
  - A token's HMAC is made after the lock is let go of. The word is queued under the lock, in its place among the events, with the room for the HMAC left blank; nothing reads a socket's queue before the socket is served, and the HMACs are written in before that. Reading a token was never under the lock. The tokens said again to open sockets (L6) are made between two takes of the lock: named under it, signed without it, queued under it at the position of then. The word of a topic's first event (`sayBorn`) - one HMAC for each socket that holds the topic and asked to resume it, once in the life of a history - was the last made under the lock. Past 32 sockets the push that makes the history signs them first, with the lock let go of (`bornAhead`): it takes the moment and the history's epoch under the lock, signs, takes the lock again and queues each word ahead of its event; a second round signs for the sockets that joined meanwhile, and what is left after it is signed under the lock. A history another push made in between is that push's, and these words are dropped. A word signed before its reader was marked is signed again when it is sent, since a token of before a mark is ended and a socket still on the topic was left open by whatever marked its reader; a `ForgetFor` in that window is not seen, and the token such a socket is given is one that does not resume - a refetch, never a replay.
  - One reader is replayed 8 MiB and 32768 events in a minute, over every handshake and every token - four full handshakes, for the tabs that come back together. Past it a resume is `too_large` and the page refetches. The review asked for a bound per token; a token is given again at every handshake, so a reader holds as many as it has dialled and the bound has to be on the reader: the session, or the address of a socket with none. 65,536 readers are counted in a minute; past that the rest are bounded by the handshake alone.
  - The sweep reads the histories 1024 to a hold of the lock, and lets go of it between two holds. It read every one in a single hold, every five seconds, and what bounds them is the sockets - 32 topics each - more than `BORGO_REALTIME_KEEP_TOPICS`: a pass keeps its place in a list of the histories, which a history dropped meanwhile moves on, and reads the ones there were when it began.
  - Not changed: a replay queues its frames under the lock, 8192 at most. The benchmark the review asks for - `Push` at p99 while 20 handshakes a second resume 32 full topics - is still owed.
- *The client* keeps the last `seq` per topic, drops an event at or below it, and treats a jump as a gap: it closes that subscription and dials with its position, which either recovers or says it cannot. The shared socket (`shared-socket.ts`) carries a position per topic.
  As built: the redial after a gap waits as any redial does, so a relay that skipped numbers is not dialled in a loop. On the shared socket a part of the page that joined a topic since the socket fell, or that did not ask to resume, is not handed the replay the others are owed. The position is held in the page's memory and nowhere else. As built after the security review (L4): the page's memory outlives a change of reader that does not reload it, and where a token cannot tell readers apart ("nobody") the next reader gave the last one's position. `resubscribe()` drops every position, on a socket of its own and on the shared one, and dials again; the page calls it at sign-in and sign-out, since nothing in the browser tells a script that an `HttpOnly` session cookie changed. An `EventSource` is closed and made again, which is the only way to take a `Last-Event-ID` back. A server that never says `__joined` (a release before this one, in a rolling deploy) opens the subscription at the first thing it says of the topic, not recovered.
  As built after the security review (L3): the word is `{"topic":…,"event":"__joined","relay":1,"data":{…}}`, and the client drops a `__joined` without `"relay":1`. A relay of 1.x relays the name, so in a fleet half upgraded a member publishing `__joined` with the room's epoch told a subscription that had just redialled there `recovered: true` with nothing replayed. A publish is written again from its topic, event and data by every release, so a key beside them cannot be published; a test holds that for this relay.
- *A slow subscriber* is still closed at 4 MiB unread — and now comes back with a position and loses nothing that is still in the ring.
- *Event streams.* A kept `SSEHub` writes `id: <epoch>.<seq>` on each frame. The browser sends the last one back by itself: the standard has the `id` field "set the last event ID buffer" and reports it on reconnection in `Last-Event-ID` (https://html.spec.whatwg.org/multipage/server-sent-events.html §9.2, read 24 December 2026). The hub replays from it, or sends one `borgo-reset` event when it cannot.
  As built: the id is `<epoch>.<seq>` followed by the hub's token for the stream (below), since a `Last-Event-ID` is a client's claim as much as a socket's position is; the stream says an id before its first event, so a browser that drops before any event still comes back with a place; and a stream of a kept hub has no queue of its own - it reads from the history, so one that does not keep up reads late or is sent `borgo-reset`, where an unkept hub skips past it in silence. A hub's latest event is always held, whatever `Bytes` says, and a hub is not counted in the bounds of the process: it is the app's own, and no client names one.

**The resume token, and why there is one.** A position is the client's claim. Without a check, somebody admitted to a room a second ago could claim position 0 and be sent the 256 events from before they were let in. The token is an HMAC, under a key the process makes at boot, of the topic, the epoch, the first position this session was given, and the session's identity; a resume is honoured only from a position at or after the one the token names. And a revocation cuts history: `borgo.Disconnect` marks the present position of every topic the closed sockets held, and no resume crosses a mark — whoever is let back in later starts from the present, and everyone else on that topic recovers by refetching once.

As built, three things were found while building and closed:

- *The mark is a count, not a position.* A member who had read everything up to the mark holds a position that does not cross it, and what follows that position was said while she was out. So the history counts its cuts, the count is in the token and under the HMAC, and a token of before a cut is honoured for no position at all; the cut also lets go of the events, which nobody could be sent any more.
- *Revocation is by reader (security review, M1).* The cut of a whole topic at every `Disconnect` let one account void the resume of everybody on every topic its socket held - a sign-out on a site-wide topic, a member leaving a large room - at a rate no limit stops. As built now: a socket is remembered by its reader (a hash of the session the handshake carried), `Disconnect` records the moment for each reader it closes, and a token given to that reader at or before it is honoured on no topic; when a token was given is its expiry less a day, already under the HMAC, in milliseconds. A mark lives as long as a token can, 65,536 are held at once (`BORGO_REALTIME_KEEP_READERS`; as built after the second review, N1: the bound was 16,384 and in effect counted closed sockets, an entry being written for each - one account with a few tabs, removed again and again, filled it, and every `Disconnect` was a topic cut from then on. A `Disconnect` now marks each reader once, a repeat at the same moment is passed over, and the entries a reader left behind are compacted), and past that - or for a socket with no session, which is "nobody" - the topics of the closed socket are cut as before and `borgo_ws_revocations_widened_total` counts it. (As built after the second review, N9: a mark is let go of by the earlier of that clock and the wall's, since a token ends by the wall's and the relay's own stays ahead once the wall ran ahead; and events age by the wall clock alone.) The moments of tokens and marks are kept in order under the relay's lock, so a clock that steps back puts no token on the wrong side of a mark.
- *`borgo.Forget(topics...)`.* `Disconnect` sees the sockets that are open; a member taken out while their socket was down has none to close and still holds a token. `Forget` is the same cut, by name, for the handler that stores the change. `hub.Forget()` is the cut of a kept hub. As built after the security review (L5): it also ends the streams that are open. Left open, each was told to reset, given a word of the present and sent every later event - the reader the call was made for among them, since the route's guard only acts at a connection. Ended, every `EventSource` reconnects through the guard.
- *A token is given again before it ends* (as built after the security review, L6). A token was made at a handshake and ended a day later, so a socket or a stream open for longer held a word that had ended, and its first drop was `token`, or a reset. Every `resumeTokenLife / 2` the relay says `__joined` again to a socket that asked to resume, for each of its topics that has a history: the topic's position, which is where the socket has read to when the word reaches it since both travel one queue, and a token given now. The client takes a word after the first as a token only, when it is of the epoch and the number it holds. 256 sockets are given theirs in one sweep, since each topic of each is an HMAC under the relay's lock. A stream of a kept hub writes an `id` with no event on the same clock.
- *`Forget` sends back the handshakes of its topics only* (as built after the security review, L7). It was counted with the Disconnects, which send back every handshake in flight: called faster than a handshake takes, it let nobody in, and unlike `Disconnect` it is called on what one user does to one room. The relay remembers what the last 64 Forgets named; a handshake reads the count when it begins and, when it joins, is sent back if a Forget since named one of its topics - or if more happened than are remembered.
- *A delivered mark past the bound* (as built after the second review, N3) cut every history of the receiving instance, which knew no topics. A message now carries, beside the readers, the topics their closed sockets held (`held`); past the bound those are cut and nothing else. A reader whose topics do not fit one message is named again in the next with the rest.
- *A message is sized as it is written, bounded where it is read, and can be signed* (as built after the second review, N7 and N8). Names were counted by their length, and JSON writes `&`, `<`, `>` six bytes each: twenty such topics were one message of 14,000 bytes that a `NOTIFY` refuses. `DeliverForget` read whatever came. It now refuses a message over 4,000 bytes, and with `BORGO_REALTIME_BUS_KEY` one whose HMAC - of the message as written without it - is not this instance's. A message carries no time: the mark is the receiver's, so a replayed one cuts again and no more.
- *A delivered mark closes sockets* (as built after the second review, N6). `DeliverForget` marked the readers named and closed nothing: the reader's socket on the receiving instance read on, and was renewed twelve hours later with a token of after the mark. It now closes that reader's sockets there, before marking, and a handshake of that reader in flight is sent back: each mark has a count, a handshake reads the count when it begins, and one whose reader was marked since does not join. A cut of topics closes nobody; a member with a socket only on another instance is reached by `ForgetReaders` or by a `Disconnect` there.
- *Revocation by key* (as built after the second review, N2). `ForgetFor` keeps a closure: two calls for one user are two of 256 entries, the 257th ends every token of the process, and no bus carries a function. `borgo.ReaderKey(func(session) string)` says once how a session names its account; a reader's marks are then filed under `key:` and the SHA-256 of the key, in the same table and under the same bound as the marks of sessions (N1), and `borgo.ForgetReaders(keys...)` writes one. It is a map entry: mergeable, sendable (`keys` in the bus message, with `streams` set), and found by any session of the account that comes back, since the handshake asks the key of the session it carries.
  - *What a token contains is unchanged.* The HMAC still covers the session identity, not the key: a token is never good under another session, key or no key, and declaring a key invalidates nothing. The mark is looked up by the key of the session that presents the token, which is the session the HMAC binds it to - so "the token's account" and "the presenting session's account" are one thing without the key being under the HMAC. A key function that panics for a session ends what that session presents.
  - *What a keyed mark does where it lands*, on the instance that made it and on each that delivers it: closes the account's sockets (before marking, so none is renewed past the mark), sends back its handshakes in flight by the mark's count, and - for `ForgetReaders` - ends its open streams of kept hubs, which are listed process-wide by reader for this. A hub's ids now also read the relay's marks, and a hub's words are given by the relay's clock so the two are ordered.
  - *Past the bound* a name has no topics to cut in its place, so the process takes a floor: every token given so far ends, every handshake in flight is judged again, and the widening is counted. With a key declared `Disconnect` and `ForgetFor` file their marks under the account too, which makes one account one entry however many sessions it signs in with - the residue N1 left.
  - *Cost at a handshake.* With a key: one call of the app's function (a JSON decode of the session) and one map read under the lock. With remembered `ForgetFor` calls: one function call and one decode each, 256 at most, outside every lock, only for a handshake that presents a token - of the order of half a millisecond at the bound. Not measured.
- *The minute's replay is the account's* (as built after the second review, N10) where a key is declared: it was the session's, and an account has as many sessions as it signs in. Without a key it stays the session's, and with no session the address's - shared behind a NAT, which the guide now says. The other residue of N10 - an account that may publish to any name under a kept pattern fills the idle histories and pushes out the longest quiet - is closed by `CanPublish` on kept patterns, as advised, and not in code.
- *Streams ended together come back apart* (as built after the second review, N5). A hub that ends a stream - `Forget`, or a revocation of its reader - first writes `retry:` with a delay drawn between one and six seconds, since a browser's own delay is one fixed number and a `Forget` was N reconnections in one instant. The per-account case no longer needs `hub.Forget()`: `ForgetReaders` and `ForgetFor` end the streams of the readers they name. The websocket client already drew its redial between half and the whole of its step, which the tests pin; nothing changed there.
- *An account-wide call, `ForgetFor`* (as built after the security review, L10). `Disconnect` ends the tokens of the sessions it finds on open sockets and `Forget` those of the topics it is handed; neither reaches the same person's session on another device, with no socket open, on topics the handler cannot list. A token's reader is a hash, so the question "is this session one of that account's" can only be asked of a session that is present: `ForgetFor(match)` keeps `match` and a mark for a day, and a handshake - or a hub's stream - that comes back with a position asks the functions kept, outside every lock, and refuses a token given at or before the mark of one that accepts. It also closes the open sockets of those sessions, through the path of `Disconnect`, which sends back the handshakes in flight. 256 functions are kept; past that the process takes a floor - every token of before ends - and counts a widening. It crosses no bus, since a function does not.
- *What the documents now say of the app's part* (L9, L10). The rule is "every revocation calls `Forget` or `ForgetFor`, always", where it was "for a member taken out while their socket was down", which no handler can know; it is in the godoc of `Keep` and of `Disconnect`, where the feature is met. A kept topic wants a `CanPublish`, passing events a topic of their own, and a `Forget` after content is deleted. One event cannot be taken out of a history: the app is never told its position, and a resume is whole or not at all. And `Disconnect` with a `CanSubscribe` that reads a lagging replica lets the socket straight back in, as it always did.
- *The token also carries an expiry* (a day), a purpose (a socket's is not an event stream's), and is 16 bytes of HMAC-SHA256 compared with `hmac.Equal` after being computed for every position that reads. The session's identity is the signed session cookie itself, or what the app's middleware said the session is; a request with no borgo session is "nobody", so in an app whose `CanSubscribe` reads something else a token is bounded by when it was given and by `Forget`, and not by who presents it.

**Cost.** As built: about 1,350 lines of Go (`ws_keep.go`, `sse_keep.go` and what `ws_relay.go` and `sse.go` gained), 250 of TypeScript, and twice that in tests. No dependency. Not built: `borgogen` does not learn `Keep` - `recovered` is a boolean on every `onOpen`, `false` where nothing is kept, and a type that marked the kept topics would say nothing a page can act on.

**Performance, and what stays equal.** A topic that is not kept takes today's path and sends today's bytes: its envelope has no `seq`, its handshake no position, and the only new work is one nil check on the topic's entry. Measured for this note: numbering an event costs 30 ns and keeping its frame in a ring 31 ns, with no allocation; a `Push` today costs 12.5 µs (`BenchmarkPush/held`, `ws_push_bench_test.go`, same machine). So a kept topic pays about half a percent, and an app that calls `Keep` nowhere pays nothing. The gate is `BenchmarkPush` and `BenchmarkBroadcast` before and after, the unkept cases against their 1.7 numbers. As built, two tests hold the same without a bench: an unkept push allocates what it did with no `Keep` in the app, and numbering and keeping an event allocate nothing. Memory is the configured bound and no more; the frame in the ring is the one already allocated for the fan-out. A replay is a burst to one socket, inside its existing queue limits.

**Security surface, and how it is closed.**

- *History is data at rest, in memory.* Bounded by count, bytes and age, never written to disk, gone at exit.
- *Reading back in time.* Closed by the token and the revocation marks, above. A topic is still public to everyone `CanSubscribe` admits (`docs/realtime.md:271`); what the token adds is "from when they were admitted".
- *The position as an input.* It is parsed as two short strings and a number and compared; a malformed one is "not recovered", never an error the client can probe.
- *Replay as amplification.* A client that reconnects in a loop asking for a full ring each time is bounded by the handshake rate limit that exists (`ws_handshake_rate.go`), by the bound of one handshake's replays, and by its own send queue; the bytes of a replay are counted in `borgo_ws_replayed_bytes_total`.
- *Memory.* The bounds above; a publish that would exceed the process bound empties the topics longest without an event first and counts it (as built after the security review, L1: the largest histories first, the longest quiet among those of one size - emptying the quietest let a writer of a few dozen fat topics, kept fresh, evict every quiet room and never a topic of its own; as built after the second review, N11: among those of one size the one that holds most goes, the longer quiet only between two that hold the same, looked for among the 64 written last and the 64 longest quiet - the longest quiet of the largest size was the established room, since a writer that takes its topics in turn is always the freshest); a full table of topics drops the ones nobody holds, those that never had an event first, so names a client made up go before a history somebody may come back for.
- *What is counted is what is held* (as built after the security review, L2). A kept event is its frame and a place in the ring (40 bytes since L8). The places were not counted - a third over `borgo_ws_kept_bytes` for small events - and an emptied history kept its ring, 256 KiB at `Events: 8192` with nothing counted. A place is counted with its frame against both bounds, and a history that holds no event lets go of its ring.
- *The token in an address.* It travels in the query of `/ws`, which nothing of borgo's logs: the access log, the refusal line and a span carry the path alone. A test holds it.

**Operations.** New series: `borgo_ws_kept_topics`, `borgo_ws_kept_bytes`, `borgo_ws_resumes_total{result="recovered|too_old|epoch|token|cut|too_large"}`, `borgo_ws_replayed_events_total`, `borgo_ws_replayed_bytes_total`, `borgo_ws_kept_evicted_topics_total`, `borgo_ws_kept_evicted_bytes_total`, and `borgo_sse_resumes_total{result="recovered|reset"}` for the hubs. The `result` label is the measure of whether the bounds fit the app: a high `too_old` means a larger ring or a longer `For`. A restart makes every resume `epoch` once, and every client refetches once — the behaviour of today, as the worst case rather than the only one.

**More than one instance.** Each instance numbers and keeps what it delivers, under its own epoch. A client that reconnects to the instance it left recovers; one that lands on another gets `recovered: false` and refetches. Correct everywhere, useful where reconnects come back to the same instance. Option B is what makes it hold across instances.

As built after the security review (M3): "correct everywhere" did not hold for a revocation. `Forget` and the revocation of a `Disconnect` reached one process, and a member removed through instance A kept the token instance B had given. `borgo.FanOutForget` and `borgo.DeliverForget` are the two ends of `FanOut` and `Deliver` for a revocation: topic names and reader hashes, made here first and handed to the app's bus after, the sender passing its own message over. Without a bus the limit stands, and [more than one instance](../more-than-one-instance.md#revocations-fanoutforget-and-deliverforget) says so.

**What breaks from 1.x.** No topic is kept unless `Keep` names it, and `onOpen` gains a field. As built, one thing: the event name `__joined` is the relay's own, and `borgo upgrade` names each line of an app that writes it (`2.0/realtime-joined`). Upgrading line: *"`borgo.Keep` gives a topic a numbered history; a subscription with `resume: true` is told at each reconnect whether it recovered what it missed. Topics that are not kept, and subscriptions that do not ask, are byte for byte as before."*

### B: A, with the history in a store — durable across restarts, one order across instances

The ring becomes an interface, as limits did with `LimitStore` and `limitpg`: `KeepOptions{Store: realtimepg.New(db)}`. The store assigns the number (a per-topic sequence in the database), so every instance agrees on order; an instance learns of an event from the bus, reads it from the store, and delivers it; a restart loses nothing, and the epoch changes only when the table is emptied. `borgo.PushTx(tx, topic, event, data)` writes the event in the app's own transaction — the event exists if and only if the change it reports committed — which is the one meaning of "durable" that an in-memory relay cannot approach.

It costs a database write per event (milliseconds where a `Push` is 12.5 µs), a table to prune, a second delivery path to keep correct, and a package to maintain per store. The protocol in the browser is A's, unchanged: B can follow A without breaking it. **Unknown that decides how it is built:** whether Postgres `LISTEN`/`NOTIFY` delivers notifications to every listener in commit order under concurrent publishers on one topic — if not, the store must be read by position rather than trusted by arrival. The experiment: 8 writers, 2 listeners, 100,000 events on one topic, comparing arrival order with sequence order.

### C: numbers without history

Only the `seq` in the envelope and the client's gap detection: an app learns *that* it missed something the moment the next event arrives, and refetches. A third of A's code, no memory, no token. It answers "ordering" and "did I miss anything", and none of "replay".

### D: stay as 1.x

Refetch on every reconnect; each app writes its own cursor.

## What the recommended option does not do

- **It does not survive a restart, and it does not span instances.** History is in the process. Durability here means "across a disconnect", not "across a deploy". That is option B.
- No acknowledgement from the browser, no delivery guarantee to a client that never comes back, no exactly-once across a refetch: the app's database is the truth, and events should carry an id the app can de-duplicate by.
- No order across topics.
- No history for a client that was never subscribed: a first join starts at the present.
- No per-user history, no presence history; `__count` is not kept.
- Events a browser publishes to a kept topic are numbered and kept like any other; there is no separate guarantee for them.
- Nothing for topics published under `Coalesce`: a window that merges events has no single position. As built this is refused where the event is pushed and not at boot - `Coalesce` is a function of the topic and the event, so which topics it gives a window cannot be known before one is pushed: `Push`, `PushEach` and `Deliver` return an error naming the topic, and a browser's publish of such an event is dropped and said once in the log.
- A room whose members are taken out by `Disconnect` often is cut often: its resumes mostly end in `cut`, which is correct and is 1.x's refetch.
  As built this no longer holds: a `Disconnect` ends the tokens of the readers it closes and of nobody else (M1, above).

## Test plan

- Order: 8 goroutines pushing 10,000 events to one topic, a subscriber checks `seq` is 1…80,000 without a gap.
- Resume: disconnect, push N, reconnect with the position — exactly N arrive, in order, before any live event, with `recovered: true`; N+1 beyond the ring gives `recovered: false` and none.
- Epoch: relay restarted between; a topic aged out and born again.
- Token: absent, forged, of another topic, of another session, from before the first join.
- Revocation: `Disconnect`, push, re-admit — nothing from before the mark, for that socket or any other.
- The slow subscriber: closed at the queue limit, resumes whole.
- Bounds: per topic count and bytes, the process bound with eviction, `For`.
- Shared socket: 32 topics, positions of each, one dropped topic.
- SSE: `Last-Event-ID` replay in Chromium, Firefox and WebKit (Playwright), and `borgo-reset`. (As built the hub is tested in Go, against requests that carry the header; the three browsers are still to be run.)
- Unkept topics: the wire bytes compared with a recording made on 1.7.
- The bench gate above.

## Attack list for the security round

1. A new member asking for position 0, 1, and every epoch seen in another tab.
2. A token replayed after sign-out, after `Disconnect`, from another session, on another topic that matches the same `Keep` pattern.
3. Resume loops: 1,000 handshakes each asking for a full ring; the handshake limiter, the bytes sent, the mutex hold time while a replay is queued.
4. Positions that are not numbers, are negative, are 2^64-1, are longer than the address limit; 32 topics each with a maximal position in one address.
5. Memory: a million distinct topics matching `room:*`, each with one event; one topic with 1 MiB events.
6. A browser publishing to a kept topic to push somebody else's events out of the ring before they reconnect.
7. `Last-Event-ID` with a newline, a NUL, another hub's epoch.
8. Timing: does a wrong token answer differently from a position that is too old?

## Size and dependencies

**Medium** for A; **large** for B. No dependency on the new renderer or on packages. B would be a package beside `limitpg` and needs a database in CI.

## The decision

Decided: **A**, built for 2.0. B is not built; the protocol in the browser is the one B would keep.

The question as it was asked:

Which of these does 2.0 build: **A** (numbered history in the process — order and replay across a disconnect, not across a restart), **B** (A, plus a store that makes it durable and one order across instances, as a package), **C** (numbers only: order and gap detection, no replay), or **D** (nothing)? And if A: is B wanted for 2.0 as well, or after it?
