// borgo deploy init <target>: caddy, nginx, systemd, socket, compose, fly or cloudrun config templated
// with the app's name and ports. never overwrites without --force
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { banner, c, g } from "./colors";

export type DeployContext = {
  name: string;
  port: string;
  apiPort: string;
  // the app's own key from `.env`, `null` when none: the configs only need to
  // know whether a key is already supplied from somewhere they must not override
  secret?: string | null;
  // the app keeps a database the way the full template does (db/migrations,
  // DB_PATH): the compose file then puts it on a volume
  database?: boolean;
  // the app runs work on a clock or from a queue (borgo.Cron, package jobs),
  // which an instance that is switched off does not
  background?: boolean;
  // a `borgo.socket` unit stands beside the service (deploy init socket): the
  // service then needs it, and is borgo itself with nothing in between
  socket?: boolean;
};

// session.go refuses a SESSION_SECRET shorter than this at startup (an unset
// one only warns, and the auth routes answer 500 until it is set)
export const SESSION_SECRET_MIN = 32;
// 48 base64url characters: over the floor, and safe unquoted on a systemd
// `Environment=` line (no spaces, no `%`, no newline)
export function randomSecret(): string {
  return randomBytes(36).toString("base64url");
}

// KEY=value, optional `export`, optional quotes, a # comment after either:
// what bun reads of the same line, and not a dotenv implementation
export function envFile(dir = "."): Record<string, string> {
  let raw: string;
  try {
    raw = readFileSync(join(dir, ".env"), "utf8");
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const found = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!found) continue;
    const quoted = found[2].match(/^(["'])(.*?)\1\s*(?:#.*)?$/);
    out[found[1]] = quoted ? quoted[2] : found[2].replace(/#.*$/, "").trim();
  }
  return out;
}

// a real environment variable beats `.env` in bun, so a config that sets
// SESSION_SECRET to anything else silently overrides the one create-borgo
// generated and invalidates every session the app ever issued
export function envSecret(dir = "."): string | null {
  const value = envFile(dir).SESSION_SECRET;
  return value && value.length >= SESSION_SECRET_MIN ? value : null;
}

export type InitArgv = { ok: true; target?: string; force: boolean } | { ok: false; reason: string };

// `--tailwind` is read off the whole argv by cli.ts before dispatching, so it is
// global. `--debug` is global only here: deploy init and pwa init go through
// parseInitArgv, which skips `--tailwind` alone and refuses `--debug`
export const GLOBAL_FLAGS = ["--tailwind", "--debug"] as const;
export const COMMAND_FLAGS: Record<string, readonly string[]> = {
  dev: [],
  // production source maps, kept out of what is served: build.ts
  // --json: the report in place of the table, build-report.ts
  build: ["--sourcemap", "--json"],
  start: [],
  export: [],
  doctor: ["--json"],
  mirror: [],
};

// A flag a major removed is not an "unknown option" to whoever still passes
// it: the refusal says it is gone, and what to run instead
// (docs/api-stability.md, "What a major may do")
export const REMOVED_FLAGS: Record<string, Record<string, string>> = {
  start: {
    // refused since 0.30, when the go binary became the front; removed in 2.0
    "--front-only":
      "--front-only was removed in borgo 2.0 - the go binary answers the public port and the render service runs behind it on loopback, so the two halves run together: start the app with `borgo start`, without the flag, on one host [BORGO_E1002]",
  },
};

// `borgo export`'s one valued option, taken off before the check below:
// --language <tag>, the one language an export of an app with localePrefix
// "never" is written in
export function exportArgv(argv: readonly string[]): { ok: true; language?: string; rest: string[] } | { ok: false; reason: string } {
  const rest: string[] = [];
  let language: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg !== "--language" && !arg.startsWith("--language=")) {
      rest.push(arg);
      continue;
    }
    if (language !== undefined) return { ok: false, reason: "--language is given twice" };
    const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
    if (!value || value.startsWith("-")) return { ok: false, reason: "--language needs a language of i18n.ts, such as --language it" };
    language = value.toLowerCase();
  }
  return { ok: true, ...(language !== undefined ? { language } : {}), rest };
}

// null when every argument is one this command knows. an unrecognised
// command is not this function's to judge: the cli's default branch prints usage
export function unknownArg(command: string, argv: readonly string[]): string | null {
  if (!Object.hasOwn(COMMAND_FLAGS, command ?? "")) return null;
  const known = COMMAND_FLAGS[command]!;
  for (const arg of argv) {
    const removed = REMOVED_FLAGS[command]?.[arg];
    if (removed) return removed;
    if (!arg.startsWith("-")) return `unexpected argument "${arg}"`;
    if (!known.includes(arg) && !GLOBAL_FLAGS.includes(arg as (typeof GLOBAL_FLAGS)[number])) {
      return `unknown option "${arg}"`;
    }
  }
  return null;
}

export function parseInitArgv(argv: string[], maxPositionals: number): InitArgv {
  const positionals: string[] = [];
  let force = false;
  for (const arg of argv) {
    if (arg === "--force") {
      force = true;
      continue;
    }
    // read off the whole argv by cli.ts, legal after any command
    if (arg === "--tailwind") continue;
    if (arg.startsWith("-")) return { ok: false, reason: `unknown option "${arg}"` };
    positionals.push(arg);
  }
  const [sub, ...rest] = positionals;
  if (sub !== "init") {
    return { ok: false, reason: sub ? `unknown subcommand "${sub}"` : "missing subcommand" };
  }
  if (rest.length > maxPositionals) {
    return { ok: false, reason: `unexpected argument "${rest[maxPositionals]}"` };
  }
  return { ok: true, target: rest[0], force };
}

// borgo.Bind caps a JSON body at 1 MiB (bindLimit in borgo.go) and answers 413
// above it; a route that takes more says so with borgo.BindMax, and then this
// line moves with it, in both generated proxies
export const BODY_LIMIT = 1024 * 1024;

// `tls internal` is the default, not a suggestion: caddy's automatic https has
// no local fallback, so `example.com { }` without it opens a real ACME order
// against Let's Encrypt for a domain the operator does not own and retries
// the failure for 30 days, with rate limits charged to the operator's account
export function caddyfile({ name, port }: DeployContext): string {
  return [
    `# ${name}: generated by borgo deploy init.`,
    "# as written this runs offline: a certificate from caddy's own local CA.",
    "# going live is two edits - your domain instead of example.com, and delete",
    "# the tls line, after which caddy gets a public certificate on its own.",
    "# borgo compresses responses itself, so no encode directive here.",
    "{",
    "    servers {",
    "        # caddy has no timeouts of its own: a client that sends its",
    "        # headers a line every few seconds is kept for as long as it likes.",
    "        # a body is borgo's to bound - by its progress, so an upload on a",
    "        # slow link is never cut - and so is how many one address sends.",
    "        timeouts {",
    "            read_header 10s",
    "            idle 2m",
    "        }",
    "    }",
    "}",
    "",
    "example.com {",
    "    # local CA, no ACME, no network. delete when the domain above is real.",
    "    tls internal",
    "    # borgo.Bind reads at most 1 MiB; a route that takes more - BindMax,",
    "    # an upload through BindMultipart (32 MiB) - needs this line raised.",
    "    request_body {",
    "        max_size 1MiB",
    "    }",
    `    reverse_proxy localhost:${port} {`,
    // set from the peer, never appended: at the edge an inbound X-Forwarded-For
    // or X-Real-IP is the client's invention
    "        # written from the peer, never from what the client sent",
    "        header_up X-Real-IP {remote_host}",
    "        header_up X-Forwarded-For {remote_host}",
    "    }",
    "}",
    "",
  ].join("\n");
}

export function nginxConf({ name, port }: DeployContext): string {
  return [
    `# ${name}: generated by borgo deploy init - replace example.com with your domain`,
    "# and uncomment the two certificate lines (or drop to `listen 80;` behind",
    "# another terminator). nginx -t fails on `listen 443 ssl` with no certificate,",
    "# so those two lines are the one edit between this file and a running nginx.",
    "# upgrade headers keep websockets alive, proxy_buffering off keeps sse streaming,",
    "# and borgo compresses responses itself (gzip off is nginx's default).",
    "",
    "# `Connection: upgrade` belongs on a request that asked to upgrade, and on",
    "# no other: a fixed value sends it on every proxied request, which stops",
    "# nginx from keeping the upstream connection alive and hands borgo a",
    "# hop-by-hop header it has to strip. this map answers `upgrade` only when",
    "# the client sent an Upgrade header and the empty string otherwise, which",
    "# makes nginx omit the Connection header entirely - no hop-by-hop on",
    "# ordinary requests, and the upstream connection free to keep alive. it",
    "# sits at http level, which is where sites-enabled is included from.",
    "map $http_upgrade $connection_upgrade {",
    "    default upgrade;",
    "    ''      '';",
    "}",
    "",
    "server {",
    "    listen 443 ssl;",
    "    server_name example.com;",
    "    server_tokens off;",
    "",
    "    # certbot writes these two; without them nginx refuses to start",
    "    # ssl_certificate     /etc/letsencrypt/live/example.com/fullchain.pem;",
    "    # ssl_certificate_key /etc/letsencrypt/live/example.com/privkey.pem;",
    "",
    // the same 1 MiB the Caddyfile caps at
    "    # borgo.Bind reads at most 1 MiB; a route that takes more - BindMax,",
    "    # an upload through BindMultipart (32 MiB) - needs this line raised.",
    "    client_max_body_size 1m;",
    "",
    "    location / {",
    `        proxy_pass http://localhost:${port};`,
    "        proxy_http_version 1.1;",
    "        proxy_set_header Upgrade $http_upgrade;",
    "        proxy_set_header Connection $connection_upgrade;",
    "        proxy_set_header Host $host;",
    // nginx adds no forwarding header on its own, and borgo judges what it is
    // told: a websocket Origin is compared against the scheme the request
    // arrived on, so behind a proxy terminating TLS, without the proto line,
    // every https origin is refused as a cross-scheme one. set, never
    // appended: at the edge an inbound chain is the client's invention. behind
    // a proxy that is not ours, add it to set_real_ip_from (nginx) /
    // trusted_proxies (caddy)
    "        # written from the peer, never from what the client sent",
    "        proxy_set_header X-Real-IP $remote_addr;",
    "        proxy_set_header X-Forwarded-For $remote_addr;",
    "        proxy_set_header X-Forwarded-Proto $scheme;",
    "        proxy_buffering off;",
    "        proxy_read_timeout 1h;",
    "    }",
    "}",
    "",
  ].join("\n");
}

// the public socket as systemd's: it stays open while the service restarts,
// and what arrives in between waits in its queue. Exactly what the front
// takes on descriptor 3 - one socket, tcp, a stream, no Accept=
export function socketUnit({ name, port }: DeployContext): string {
  return [
    "[Unit]",
    `Description=${name} (borgo app): the public socket`,
    "",
    "[Socket]",
    "# the address visitors reach: PORT and BORGO_HOST are not read by a service",
    "# started on this socket. Behind a proxy on the same box, 127.0.0.1:" + port + ".",
    "# A port below 1024 needs no capability in the service: systemd opens it.",
    "# One ListenStream= and no Accept=: borgo refuses anything else.",
    `ListenStream=${port}`,
    "",
    "[Install]",
    "WantedBy=sockets.target",
    "",
  ].join("\n");
}

export function systemdUnit({ name, port, apiPort, socket }: DeployContext): string {
  // the key is never written here: a unit file lands in the project directory,
  // is world-readable under /etc/systemd/system and shows in `systemctl show`
  const session = [
    "# secrets stay in the app's gitignored .env and never in this file. the",
    "# leading dash tolerates its absence; what the file sets wins over the",
    "# Environment= lines above, which is why the ports come from it too.",
    `EnvironmentFile=-/srv/${name}/.env`,
  ];
  // 9.0 UNSAFE from `systemd-analyze security` without this set. MemoryDenyWriteExecute
  // is deliberately absent: bun jits, and it would refuse to start
  const hardening = [
    "NoNewPrivileges=yes",
    "ProtectSystem=strict",
    "ProtectHome=yes",
    "PrivateTmp=yes",
    "PrivateDevices=yes",
    "ProtectKernelTunables=yes",
    "ProtectControlGroups=yes",
    "ProtectKernelModules=yes",
    "ProtectClock=yes",
    "ProtectHostname=yes",
    "RestrictSUIDSGID=yes",
    "RestrictNamespaces=yes",
    "RestrictRealtime=yes",
    "LockPersonality=yes",
    "SystemCallArchitectures=native",
    "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX",
    "# nothing here needs a capability: not root, and the port is above 1024.",
    "CapabilityBoundingSet=",
    "UMask=0077",
    "# the app writes only under its own directory; anywhere else it writes",
    "# (a database, a cache) has to be listed here too, or the write fails.",
    `ReadWritePaths=/srv/${name}`,
  ];
  return [
    "[Unit]",
    `Description=${name} (borgo app)`,
    ...(socket
      ? [
          `# the public port is ${name}.socket's: it stays open while this service`,
          "# restarts, and connections that arrive in between wait instead of",
          "# being refused",
          `Requires=${name}.socket`,
          `After=network.target ${name}.socket`,
        ]
      : ["After=network.target"]),
    "",
    "[Service]",
    `WorkingDirectory=/srv/${name}`,
    "# absolute path is systemd's rule, not borgo's: check yours with `command -v bun`.",
    "# the official installer writes ~/.bun/bin/bun, which is not readable by User=",
    "# below - copy or symlink it somewhere system-wide, or point this line at it.",
    ...(socket
      ? [
          "# borgo itself, not `bun run start`: systemd hands the socket to the",
          "# process it starts and to no other, and borgo takes it only as that",
          "# process - through a script or a runner in between it is refused",
          "# (BORGO_E3131). A start script that does more than `borgo start`",
          "# has to do it elsewhere",
          `ExecStart=/usr/local/bin/bun /srv/${name}/node_modules/.bin/borgo start`,
        ]
      : ["ExecStart=/usr/local/bin/bun run start"]),
    "Environment=NODE_ENV=production",
    `Environment=PORT=${port}`,
    "# the api's listener, loopback-only: the render service beside it calls",
    "# this for every loader. Set it to keep it off a port something else wants",
    `Environment=API_PORT=${apiPort}`,
    ...session,
    "# bun's outbound fetch pool defaults to 256 and is fixed at boot: it",
    "# ceilings how many loader calls the render service can have in flight",
    "Environment=BUN_CONFIG_MAX_HTTP_REQUESTS=16384",
    "Restart=on-failure",
    "User=www-data",
    "",
    ...hardening,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

export function composeYml({ port, secret, database }: DeployContext): string {
  // `:?` stops the deploy on a missing key instead of a 500 on every login;
  // an app with no key gets no line, or this file overrides a correct .env
  const session = secret
    ? [
        "      # read from the .env beside this file, which docker compose",
        "      # interpolates and the image never receives (.dockerignore",
        "      # excludes it). required on purpose: a missing key must stop the",
        "      # deploy, not turn up later as a 500 on every login.",
        '      SESSION_SECRET: "${SESSION_SECRET:?missing - create-borgo writes one into .env, or generate one with openssl rand -base64 48}"',
      ]
    : [
        "      # this app signs no sessions yet. adding borgo.SetSession later?",
        "      # it needs SESSION_SECRET (32+ random characters) or every session",
        "      # route answers 500 - put it in the .env beside this file and",
        '      # declare it here as: SESSION_SECRET: "${SESSION_SECRET:?missing}"',
      ];
  return [
    "services:",
    "  app:",
    "    build: .",
    "    ports:",
    `      - "${port}:${port}"`,
    "    environment:",
    "      NODE_ENV: production",
    `      PORT: "${port}"`,
    ...session,
    "      # bun's outbound fetch pool defaults to 256 and is fixed at boot:",
    "      # it ceilings how many loader calls the render service can have in",
    "      # flight. The api and the render service listen on loopback only,",
    "      # so the one port above is the whole public surface",
    '      BUN_CONFIG_MAX_HTTP_REQUESTS: "16384"',
    "      # whose X-Forwarded-For is believed: unset, loopback alone. A",
    "      # reverse proxy on the host reaches this container from the",
    "      # bridge's gateway, and one in this compose file from its own",
    "      # address: name it, or every visitor counts as the proxy. Without",
    "      # a proxy leave it unset - Docker Desktop and Podman hand over",
    "      # every visitor from a private address, and the header is theirs.",
    '      # BORGO_TRUSTED_PROXIES: "172.16.0.0/12"',
    ...(database ? ["      DB_PATH: /data/app.db"] : []),
    "    restart: unless-stopped",
    // /healthz answers 200 with the render service down - the state is in the
    // body, so a status-code probe never fires. docker marks unhealthy, never restarts
    "    healthcheck:",
    "      # /healthz answers 200 even when the render service is down - the",
    "      # state is in the body. bun is the runtime image's own binary, so no",
    "      # curl needed.",
    `      test: ["CMD", "bun", "-e", "fetch('http://127.0.0.1:${port}/healthz').then(r=>r.text()).then(t=>process.exit(t.includes('\\"status\\":\\"ok\\"')?0:1)).catch(()=>process.exit(1))"]`,
    "      interval: 30s",
    "      timeout: 5s",
    "      start_period: 20s",
    "      retries: 3",
    ...(database
      ? [
          "    # the database (db/migrations, applied at boot) on a volume, so it",
          "    # outlives the container. the Dockerfile creates /data owned by the",
          "    # image's user; a volume at a path the image does not have is",
          "    # created root-owned and the app cannot write there",
          "    volumes:",
          "      - data:/data",
          "volumes:",
          "  data:",
        ]
      : [
          "# this app has no db/migrations, so no volume is written for it. one",
          "# that keeps a database or files (borgo.Uploads) needs one, or they",
          "# live in the container and go with it. the scaffolded Dockerfile",
          "# creates /data owned by the image's user, so this is the change:",
          "#   environment:",
          "#     DB_PATH: /data/app.db",
          "#   volumes:",
          "#     - data:/data",
          "# volumes:",
          "#   data:",
        ]),
    "",
  ].join("\n");
}

// a name both platforms take: lower case, digits and dashes, a letter first
const serviceName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 49)
    .replace(/-+$/, "") || "borgo-app";

export function flyToml({ name, port, secret, database, background }: DeployContext): string {
  const app = serviceName(name);
  return [
    "# the image the Dockerfile builds, switched off when nobody asks for it.",
    `app = "${app}"`,
    "# the region nearest to the visitors: fly platform regions",
    'primary_region = "fra"',
    "# fly waits 5 seconds unless told: the front has 10 to finish what is in",
    "# flight (BORGO_SHUTDOWN_TIMEOUT)",
    "kill_timeout = 15",
    "",
    "[env]",
    `  PORT = "${port}"`,
    "  # the public address: https is fly's to end, and cookies are Secure by this",
    `  BORGO_ORIGIN = "https://${app}.fly.dev"`,
    "  # fly's proxy writes the app's OWN public address last in X-Forwarded-For,",
    "  # so that address has to be named too, or every visitor counts as one and",
    "  # shares one allowance of every limit. after the first deploy:",
    "  #   fly ips list",
    '  # and add each of them here: "private,66.241.0.1,2a09:8280:1::1"',
    '  BORGO_TRUSTED_PROXIES = "private"',
    ...(database ? ['  DB_PATH = "/data/app.db"'] : []),
    ...(secret
      ? ["  # SESSION_SECRET is a secret, not a line here:", "  #   fly secrets set SESSION_SECRET=<the one in .env>"]
      : []),
    "",
    "[http_service]",
    `  internal_port = ${port}`,
    "  force_https = true",
    '  # "suspend" wakes faster and keeps the page cache, with memory up to 2 GB;',
    "  # the connections the app held, a database's among them, are dead by then",
    '  auto_stop_machines = "stop"',
    "  auto_start_machines = true",
    ...(background
      ? [
          "  # one stays on: this app has work of its own (borgo.Cron or jobs), and a",
          "  # machine that is off runs none of it",
          "  min_machines_running = 1",
        ]
      : ["  min_machines_running = 0"]),
    "",
    "  # an open event stream or websocket counts as a request, and keeps its",
    "  # machine on",
    "  [http_service.concurrency]",
    '    type = "requests"',
    "    soft_limit = 200",
    "    hard_limit = 1000",
    "",
    "  [[http_service.checks]]",
    '    method = "GET"',
    '    path = "/readyz"',
    '    interval = "30s"',
    '    timeout = "5s"',
    '    grace_period = "10s"',
    "",
    "[[vm]]",
    '  size = "shared-cpu-1x"',
    '  memory = "512mb"',
    ...(database
      ? [
          "",
          "# the database on a volume, which one machine holds: keep a single one",
          "# (fly scale count 1), or move the app to Postgres",
          "[mounts]",
          '  source = "data"',
          '  destination = "/data"',
        ]
      : []),
    "",
  ].join("\n");
}

export function cloudRunYaml({ name, port, secret, database, background }: DeployContext): string {
  return [
    "# the image the Dockerfile builds, switched off when nobody asks for it.",
    "# IMAGE is what `gcloud builds submit --tag` pushed",
    "apiVersion: serving.knative.dev/v1",
    "kind: Service",
    "metadata:",
    `  name: ${serviceName(name)}`,
    "spec:",
    "  template:",
    "    metadata:",
    "      annotations:",
    ...(background
      ? [
          "        # one stays on: this app has work of its own (borgo.Cron or jobs),",
          "        # and an instance that is off runs none of it",
          '        autoscaling.knative.dev/minScale: "1"',
        ]
      : ['        autoscaling.knative.dev/minScale: "0"']),
    "        # the page cache, the event streams and the limits are each instance's",
    "        # own: read docs/more-than-one-instance.md before raising this",
    '        autoscaling.knative.dev/maxScale: "1"',
    "        # instance-based billing. with the other kind the cpu is taken away",
    "        # between requests, and with it the copy of a cached page being",
    "        # rendered again, the purges, the traces and the jobs",
    '        run.googleapis.com/cpu-throttling: "false"',
    '        run.googleapis.com/startup-cpu-boost: "true"',
    "    spec:",
    "      containerConcurrency: 250",
    "      # an event stream or a websocket is cut at this many seconds, 3600 at",
    "      # most, and the browser opens it again",
    "      timeoutSeconds: 3600",
    "      containers:",
    "        - image: IMAGE",
    "          ports:",
    "            # cloud run hands this to the app as PORT",
    `            - containerPort: ${port}`,
    "          env:",
    "            # the service's public address, printed by the first deploy:",
    "            # cookies are Secure by this",
    "            # - name: BORGO_ORIGIN",
    "            #   value: https://...",
    "            # the address google's front end reaches the container from. if",
    "            # the log says another one carries X-Forwarded-For, name that",
    "            - name: BORGO_TRUSTED_PROXIES",
    "              value: 169.254.0.0/16",
    "            # cloud run kills 10 seconds after it asks to stop",
    "            - name: BORGO_SHUTDOWN_TIMEOUT",
    "              value: 8s",
    ...(secret
      ? [
          "            # the key in .env, from secret manager:",
          "            #   gcloud secrets create session-secret --data-file=-",
          "            - name: SESSION_SECRET",
          "              valueFrom:",
          "                secretKeyRef:",
          "                  name: session-secret",
          "                  key: latest",
        ]
      : []),
    ...(database
      ? [
          "            # the disk here is memory, and goes with the instance: a SQLite",
          "            # file would too. this app needs a Postgres before it is deployed",
          "            # (docs/database.md), and a bucket for its uploads",
        ]
      : []),
    "          resources:",
    "            limits:",
    '              cpu: "1"',
    "              memory: 512Mi",
    "          startupProbe:",
    "            httpGet:",
    "              path: /readyz",
    `              port: ${port}`,
    "            periodSeconds: 1",
    "            failureThreshold: 60",
    "",
  ].join("\n");
}

export const targets: Record<string, { file: string; render: (ctx: DeployContext) => string; next: (ctx: DeployContext) => string }> = {
  caddy: {
    file: "Caddyfile",
    render: caddyfile,
    next: () => "caddy run --config Caddyfile - local cert as written; for a real domain, set it and delete `tls internal`",
  },
  nginx: {
    file: "site.conf",
    render: nginxConf,
    next: ({ name }) => `set your domain and certs, then link it: /etc/nginx/sites-enabled/${name}.conf`,
  },
  systemd: {
    file: "borgo.service",
    render: systemdUnit,
    next: ({ name }) =>
      `copy to /etc/systemd/system/${name}.service, then: systemctl enable --now ${name}`,
  },
  socket: {
    file: "borgo.socket",
    render: socketUnit,
    next: ({ name }) =>
      `copy to /etc/systemd/system/${name}.socket beside ${name}.service, then: systemctl enable --now ${name}.socket ${name}`,
  },
  compose: {
    file: "docker-compose.yml",
    render: composeYml,
    next: () => "docker compose up -d",
  },
  fly: {
    file: "fly.toml",
    render: flyToml,
    next: ({ name, database }) =>
      `fly apps create ${serviceName(name)}, ${database ? "fly volumes create data, " : ""}fly deploy - then fly ips list, and name those addresses in BORGO_TRUSTED_PROXIES`,
  },
  cloudrun: {
    file: "cloudrun.yaml",
    render: cloudRunYaml,
    next: ({ database }) =>
      `${database ? "move the database to Postgres, " : ""}set IMAGE, then: gcloud run services replace cloudrun.yaml`,
  },
};

// from the app's `.env`, never from the shell that ran `deploy init`: an
// exported PORT from another project would be baked into every generated file
function portOf(value: string | undefined, fallback: string): string {
  const n = Number(value);
  return value && /^\d+$/.test(value) && n >= 1 && n <= 65535 ? value : fallback;
}

// whether api/ or main.go name borgo.Cron or import the jobs package: read as
// text, which a comment can fool towards an instance that stays on
function runsInBackground(dir: string): boolean {
  let files: string[] = [];
  try {
    files = readdirSync(join(dir, "api"), { recursive: true, encoding: "utf8" }).map((file) => join("api", file));
  } catch {}
  return [...files, "main.go"].some((file) => {
    if (!file.endsWith(".go") || file.endsWith("_test.go")) return false;
    try {
      return /\bborgo\.Cron\b|"github\.com\/LuigiDavideMicca\/borgo\/(?:jobs|cron)"/.test(readFileSync(join(dir, file), "utf8"));
    } catch {
      return false;
    }
  });
}

export function projectContext(dir = "."): DeployContext {
  let name = "borgo-app";
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string };
    if (pkg.name) name = pkg.name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || name;
  } catch {}
  const env = envFile(dir);
  const secret = env.SESSION_SECRET;
  return {
    name,
    port: portOf(env.PORT, "3000"),
    apiPort: portOf(env.API_PORT, "3501"),
    secret: secret && secret.length >= SESSION_SECRET_MIN ? secret : null,
    database: existsSync(join(dir, "db", "migrations")),
    background: runsInBackground(dir),
    socket: existsSync(join(dir, targets.socket.file)),
  };
}

// both ignore files: the unit is deployment-local (host paths, host user) and
// the file an operator hand-edits when they want an `Environment=` line
export function ensureIgnored(dir: string, ignoreFile: string, entry: string): "added" | "present" | "failed" {
  const path = join(dir, ignoreFile);
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {}
  if (text.split("\n").some((line) => line.trim() === entry)) return "present";
  const gap = text && !text.endsWith("\n") ? "\n" : "";
  try {
    writeFileSync(path, `${text}${gap}# deployment-local, and never a place for a key\n${entry}\n`);
  } catch {
    return "failed";
  }
  return "added";
}

export function deployInit(target: string | undefined, force = false, dir = "."): number {
  console.log(`\n  ${banner("deploy")}\n`);
  const known = Object.keys(targets).join("|");
  if (!target || !Object.hasOwn(targets, target)) {
    if (target) console.log(`  ${c.red(g.err)} unknown target "${target}"`);
    console.log(`  usage: borgo deploy init <${known}> [--force]\n`);
    return 1;
  }

  const { file, render, next } = targets[target];
  const path = join(dir, file);
  if (existsSync(path) && !force) {
    console.log(`  ${c.red(g.err)} ${file} already exists ${c.dim(`${g.dot} rerun with --force to overwrite`)}\n`);
    return 1;
  }

  const ctx = projectContext(dir);
  try {
    writeFileSync(path, render(ctx));
  } catch (error) {
    console.log(`  ${c.red(g.err)} cannot write ${file}: ${error instanceof Error ? error.message : error}\n`);
    return 1;
  }
  console.log(`  ${c.sage(g.ok)} ${file} ${c.dim(`${g.dot} ${target} config for ${ctx.name} on port ${ctx.port}`)}`);

  if (target === "systemd" || target === "socket") {
    for (const ignoreFile of [".gitignore", ".dockerignore"]) {
      if (ensureIgnored(dir, ignoreFile, file) === "added") {
        console.log(`  ${c.sage(g.ok)} ${ignoreFile} ${c.dim(`${g.dot} ${file} added`)}`);
      }
    }
  }
  if (target === "socket") {
    // the service beside it has to be the one for a socket. One already
    // written may have been edited: it is not rewritten, it is said
    let service: string | null = null;
    try {
      service = readFileSync(join(dir, targets.systemd.file), "utf8");
    } catch {}
    if (service === null) {
      console.log(`  ${c.terracotta(g.arrow)} no ${targets.systemd.file} yet ${c.dim(`${g.dot} borgo deploy init systemd writes the service that starts on this socket`)}`);
    } else if (!service.split("\n").some((line) => line.trim() === `Requires=${ctx.name}.socket`)) {
      console.log(
        `  ${c.terracotta(g.arrow)} ${targets.systemd.file} was written for a port of its own ${c.dim(`${g.dot} borgo deploy init systemd --force rewrites it for the socket (Requires=, After=, and an ExecStart= that is borgo itself)`)}`,
      );
    }
  }
  if (target === "systemd") {
    // printed, not written: a terminal is not a file anything commits
    if (!ctx.secret) {
      console.log(`  ${c.terracotta(g.arrow)} no SESSION_SECRET in .env ${c.dim(`${g.dot} echo 'SESSION_SECRET=${randomSecret()}' >> .env`)}`);
    }
  }

  console.log(`  ${c.terracotta(g.arrow)} ${next(ctx)}\n`);
  return 0;
}
