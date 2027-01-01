import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deployInit, projectContext, splitComposeYml, systemdUnit, targets, tlsDropIn } from "../src/deploy";

// `borgo deploy init split`: the compose file of the two halves in two
// containers, joined by a directory of sockets. `borgo deploy init tls`: the
// drop-in that makes the systemd service answer https itself

const ctx = { name: "my-app", port: "3000", apiPort: "3501" };
const KEY = "k".repeat(48);

const repoRoot = join(import.meta.dir, "../../..");

function quietly<T>(fn: () => T): { value: T; out: string } {
  const real = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => void lines.push(args.join(" "));
  try {
    return { value: fn(), out: lines.join("\n") };
  } finally {
    console.log = real;
  }
}

const app = (env = "", extra: { database?: boolean; socket?: boolean } = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-split-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "my-app" }));
  if (env) writeFileSync(join(dir, ".env"), env);
  if (extra.database) mkdirSync(join(dir, "db", "migrations"), { recursive: true });
  if (extra.socket) writeFileSync(join(dir, "borgo.socket"), "[Socket]\nListenStream=443\n");
  return dir;
};

// run `fn` with these in the shell's environment, and put it back
function shell<T>(env: Record<string, string>, fn: () => T): T {
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

type Service = {
  build?: string;
  image?: string;
  command: string[];
  user: string;
  ports?: string[];
  environment: Record<string, string>;
  volumes: string[];
  secrets: string[];
  restart: string;
  healthcheck?: { test: string[]; interval: string; timeout: string; start_period: string; retries: number };
};
type Compose = {
  services: Record<string, Service>;
  volumes: Record<string, { driver_opts?: Record<string, string> } | null>;
  secrets: Record<string, { file: string }>;
};
const parse = (text: string) => Bun.YAML.parse(text) as Compose;

// what a unit sets, without what it says about it
const directives = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));

describe("the split compose file", () => {
  const file = parse(splitComposeYml(ctx));
  const { front, render } = file.services;

  test("two services, the front and the render service, and no other", () => {
    expect(Object.keys(file.services)).toEqual(["front", "render"]);
  });

  // cli.ts runs dist/api and nothing else for --front; --render is borgo start
  test("each runs its own half", () => {
    expect(front.command).toEqual(["/app/dist/api"]);
    expect(render.command).toEqual(["bun", "/app/node_modules/.bin/borgo", "start", "--render"]);
    expect(render.command).not.toContain("--front");
  });

  // a socket is opened by its owner alone (mode 0600): two users, no link
  test("both run as the same user, and the directory is that user's alone", () => {
    expect(front.user).toBe(render.user);
    const [uid, gid] = front.user.split(":");
    expect(uid).toMatch(/^\d+$/);
    expect(file.volumes.link?.driver_opts).toEqual({ type: "tmpfs", device: "tmpfs", o: `uid=${uid},gid=${gid},mode=0700` });
  });

  test("both mount the link directory and name it", () => {
    for (const half of [front, render]) {
      expect(half.volumes).toContain("link:/run/borgo");
      expect(half.environment.BORGO_LINK_DIR).toBe("/run/borgo");
    }
  });

  test("the key is a secret file both read, and a path in the environment", () => {
    expect(file.secrets).toEqual({ borgo_key: { file: "./borgo_key" } });
    for (const half of [front, render]) {
      expect(half.secrets).toEqual(["borgo_key"]);
      expect(half.environment.BORGO_INTERNAL_KEY_FILE).toBe("/run/secrets/borgo_key");
      expect(half.environment.BORGO_INTERNAL_KEY).toBeUndefined();
    }
  });

  test("the public port is the front's, and the render service publishes none", () => {
    // on this machine alone: a port docker publishes on every address is
    // past the host's firewall, and this one speaks plain http
    expect(front.ports).toEqual(["127.0.0.1:3000:3000"]);
    expect(front.environment.PORT).toBe("3000");
    expect(render.ports).toBeUndefined();
    expect(render.environment.PORT).toBeUndefined();
  });

  // link.ts frontDownExit: ten seconds or more, as 90s or 2m
  test("the render service leaves when the front stays down, and both come back", () => {
    expect(render.environment.BORGO_FRONT_DOWN_EXIT).toMatch(/^(\d{2,}s|\d+m)$/);
    expect(front.environment.BORGO_FRONT_DOWN_EXIT).toBeUndefined();
    expect(front.restart).toBe("unless-stopped");
    expect(render.restart).toBe("unless-stopped");
  });

  test("the front has the healthcheck of the one-container file, on its own port", () => {
    expect(front.healthcheck?.test.join(" ")).toContain("://127.0.0.1:3000/healthz");
    // https when the front holds the certificate, by the two variables it
    // reads itself: asked in plain http a TLS port answers 400, and the
    // container was marked unhealthy while it served (seen in the lab)
    expect(front.healthcheck?.test.join(" ")).toContain("process.env.BORGO_TLS_CERT&&process.env.BORGO_TLS_KEY");
    expect(front.healthcheck).toMatchObject({ interval: "30s", timeout: "5s", start_period: "20s", retries: 3 });
    expect(render.healthcheck).toBeUndefined();
  });

  // front.go: the two cannot both say where the render service is
  test("nothing names the render service by an address", () => {
    for (const half of [front, render]) {
      expect(half.environment.BORGO_RENDER_URL).toBeUndefined();
      expect(half.environment.BORGO_RENDER_PORT).toBeUndefined();
      expect(half.environment.API_PORT).toBeUndefined();
    }
  });

  test("the port is the app's own, from its .env, and not the shell's", () => {
    const dir = app("PORT=8443\n");
    const made = shell({ PORT: "5173" }, () => parse(splitComposeYml(projectContext(dir))));
    expect(made.services.front.ports).toEqual(["127.0.0.1:8443:8443"]);
    expect(made.services.front.environment.PORT).toBe("8443");
    expect(made.services.front.healthcheck?.test.join(" ")).toContain("127.0.0.1:8443");
    expect(JSON.stringify(made)).not.toContain("5173");
  });
});

describe("the session key and the database in the split", () => {
  // the Go half signs the sessions and opens the database: router.ts never holds the key
  test("an app with a key: required of compose on the front, and the key itself nowhere", () => {
    const text = splitComposeYml(projectContext(app(`SESSION_SECRET=${KEY}\n`)));
    expect(text).not.toContain(KEY);
    const { front, render } = parse(text).services;
    expect(front.environment.SESSION_SECRET).toStartWith("${SESSION_SECRET:?");
    expect(render.environment.SESSION_SECRET).toBeUndefined();
  });

  test("an app without one gets no line", () => {
    const { front, render } = parse(splitComposeYml(ctx)).services;
    expect(front.environment.SESSION_SECRET).toBeUndefined();
    expect(render.environment.SESSION_SECRET).toBeUndefined();
  });

  test("an app with db/migrations keeps its database on a volume of the front's", () => {
    const made = parse(splitComposeYml(projectContext(app("", { database: true }))));
    expect(made.services.front.environment.DB_PATH).toBe("/data/app.db");
    expect(made.services.front.volumes).toEqual(["link:/run/borgo", "data:/data"]);
    expect(made.services.render.volumes).toEqual(["link:/run/borgo"]);
    expect(made.services.render.environment.DB_PATH).toBeUndefined();
    expect(Object.keys(made.volumes)).toEqual(["link", "data"]);
  });

  test("an app without has the link volume alone", () => {
    const made = parse(splitComposeYml(ctx));
    expect(made.services.front.volumes).toEqual(["link:/run/borgo"]);
    expect(made.services.front.environment.DB_PATH).toBeUndefined();
    expect(Object.keys(made.volumes)).toEqual(["link"]);
  });

  test("no key in the file, whatever the .env holds", () => {
    const internal = "i".repeat(48);
    const dir = app(`SESSION_SECRET=${KEY}\nBORGO_INTERNAL_KEY=${internal}\nBORGO_PUSH_KEY=${"p".repeat(40)}\n`, { database: true });
    for (const text of [splitComposeYml(projectContext(dir)), tlsDropIn(projectContext(dir))]) {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain(internal);
      expect(text).not.toContain("p".repeat(40));
      expect(text).not.toContain("BEGIN");
    }
  });
});

describe("the tls drop-in", () => {
  const set = (text: string) => directives(text);

  test("on a port of the service's own: the two files, port 443 and the one capability it takes", () => {
    expect(set(tlsDropIn(ctx))).toEqual([
      "[Service]",
      "Environment=BORGO_TLS_CERT=/etc/borgo/fullchain.pem",
      "Environment=BORGO_TLS_KEY=/etc/borgo/privkey.pem",
      "Environment=PORT=443",
      "AmbientCapabilities=CAP_NET_BIND_SERVICE",
      "CapabilityBoundingSet=CAP_NET_BIND_SERVICE",
      // the capability reaches the render process too: of the ports below
      // 1024 the unit may bind 443 and no other (tried on systemd 259)
      "SocketBindAllow=tcp:443",
      "SocketBindDeny=1-1023",
    ]);
  });

  // the unit reads .env after the drop-in and its PORT wins: a port below
  // 1024 named there is one the front will really open, and a drop-in that
  // allowed 443 alone made that bind fail with EPERM
  test("a port below 1024 named in .env is allowed beside 443", () => {
    expect(set(tlsDropIn({ ...ctx, envPort: "444" }))).toEqual([
      "[Service]",
      "Environment=BORGO_TLS_CERT=/etc/borgo/fullchain.pem",
      "Environment=BORGO_TLS_KEY=/etc/borgo/privkey.pem",
      "Environment=PORT=443",
      "AmbientCapabilities=CAP_NET_BIND_SERVICE",
      "CapabilityBoundingSet=CAP_NET_BIND_SERVICE",
      "SocketBindAllow=tcp:443",
      "SocketBindAllow=tcp:444",
      "SocketBindDeny=1-1023",
    ]);
  });

  test("a port from 1024 up, or 443 itself, in .env adds nothing: it was never refused", () => {
    for (const envPort of ["8443", "3000", "443"]) expect(set(tlsDropIn({ ...ctx, envPort }))).toEqual(set(tlsDropIn(ctx)));
  });

  test("the command reads the port of .env, and says what the limit does where the drop-in's comment is not read", () => {
    const dir = app();
    writeFileSync(join(dir, ".env"), "PORT=444\n");
    const { out } = quietly(() => deployInit("tls", false, dir));
    expect(readFileSync(join(dir, "borgo-tls.conf"), "utf8")).toContain("SocketBindAllow=tcp:443\nSocketBindAllow=tcp:444\nSocketBindDeny=1-1023");
    expect(out).toContain("444");
    // another port below 1024 is refused until the drop-in names it
    expect(out).toContain("EPERM");
    expect(out).toContain("SocketBindAllow");
    // and where systemd cannot load the limit the unit starts without it
    expect(out).toContain("without the limit");
    expect(out).toContain("systemctl show");
    const plain = app();
    const said = quietly(() => deployInit("tls", false, plain)).out;
    expect(readFileSync(join(plain, "borgo-tls.conf"), "utf8")).toContain("SocketBindAllow=tcp:443\nSocketBindDeny=1-1023");
    expect(said).toContain("EPERM");
    expect(said).toContain("without the limit");
  });

  // systemd opens the port, PORT is not read, and the service needs nothing
  test("beside a socket unit: the two files and nothing else", () => {
    expect(set(tlsDropIn({ ...ctx, socket: true }))).toEqual([
      "[Service]",
      "Environment=BORGO_TLS_CERT=/etc/borgo/fullchain.pem",
      "Environment=BORGO_TLS_KEY=/etc/borgo/privkey.pem",
    ]);
    expect(set(tlsDropIn(projectContext(app("", { socket: true }))))).toHaveLength(3);
  });

  // the generated unit empties the bounding set: an ambient capability
  // outside it is refused, so the drop-in has to put the one back
  test("the capability it asks for is in the bounding set it leaves", () => {
    expect(directives(systemdUnit(ctx))).toContain("CapabilityBoundingSet=");
    const lines = set(tlsDropIn(ctx));
    const of = (name: string) => lines.filter((l) => l.startsWith(`${name}=`)).map((l) => l.slice(name.length + 1));
    expect(of("CapabilityBoundingSet")).toEqual(of("AmbientCapabilities"));
  });

  test("paths, never contents, and both variables or neither", () => {
    for (const text of [tlsDropIn(ctx), tlsDropIn({ ...ctx, socket: true })]) {
      const env = set(text).filter((l) => l.startsWith("Environment=BORGO_TLS_"));
      expect(env).toHaveLength(2);
      for (const line of env) expect(line.split("=")[2]).toMatch(/^\/[\w./-]+\.pem$/);
    }
  });

  // tls_unix.go: perm&0o077 != 0 is BORGO_E3112
  test("it says what the front refuses of the key file, by its code", () => {
    const text = tlsDropIn(ctx);
    expect(text).toContain("BORGO_E3112");
    expect(text).toContain("chmod 600");
    expect(text).toContain(`/etc/systemd/system/${ctx.name}.service.d/`);
  });

  test("the port is 443 whatever the app's .env and the shell say", () => {
    const text = shell({ PORT: "5173" }, () => tlsDropIn(projectContext(app("PORT=8080\n"))));
    expect(set(text)).toContain("Environment=PORT=443");
    expect(text).not.toContain("5173");
  });
});

describe("deploy init split and deploy init tls", () => {
  test("are targets, and write their files", () => {
    expect(targets.split.file).toBe("docker-compose.split.yml");
    expect(targets.tls.file).toBe("borgo-tls.conf");
    const dir = app();
    expect(quietly(() => deployInit("split", false, dir)).value).toBe(0);
    expect(quietly(() => deployInit("tls", false, dir)).value).toBe(0);
    expect(readFileSync(join(dir, "docker-compose.split.yml"), "utf8")).toBe(splitComposeYml(projectContext(dir)));
    expect(readFileSync(join(dir, "borgo-tls.conf"), "utf8")).toBe(tlsDropIn(projectContext(dir)));
  });

  test("the one-container compose file is not touched by split", () => {
    const dir = app();
    quietly(() => deployInit("compose", false, dir));
    const before = readFileSync(join(dir, "docker-compose.yml"), "utf8");
    quietly(() => deployInit("split", false, dir));
    expect(readFileSync(join(dir, "docker-compose.yml"), "utf8")).toBe(before);
  });

  test("the usage names every target", () => {
    const { out } = quietly(() => deployInit(undefined, false, app()));
    expect(out).toContain(`<${Object.keys(targets).join("|")}>`);
    expect(out).toContain("split");
    expect(out).toContain("tls");
  });

  test.each(["split", "tls"])("%s refuses to overwrite without --force", (target) => {
    const dir = app();
    const path = join(dir, targets[target].file);
    expect(quietly(() => deployInit(target, false, dir)).value).toBe(0);
    writeFileSync(path, "edited by hand\n");
    const refused = quietly(() => deployInit(target, false, dir));
    expect(refused.value).toBe(1);
    expect(refused.out).toContain("already exists");
    expect(readFileSync(path, "utf8")).toBe("edited by hand\n");
    expect(quietly(() => deployInit(target, true, dir)).value).toBe(0);
    expect(readFileSync(path, "utf8")).not.toBe("edited by hand\n");
  });

  // the key file sits beside the compose file: a `docker build .` or a
  // `git add .` must not take it
  test("split keeps the key file out of git and out of the image, and writes none", () => {
    const dir = app();
    const { out } = quietly(() => deployInit("split", false, dir));
    for (const ignore of [".gitignore", ".dockerignore"]) {
      expect(readFileSync(join(dir, ignore), "utf8").split("\n")).toContain("borgo_key");
    }
    expect(existsSync(join(dir, "borgo_key"))).toBe(false);
    expect(out).toContain("openssl rand -base64 48 > borgo_key");
    expect(out).toContain("docker compose -f docker-compose.split.yml up -d");
  });

  test("the drop-in is deployment-local, as the unit is", () => {
    const dir = app();
    quietly(() => deployInit("tls", false, dir));
    for (const ignore of [".gitignore", ".dockerignore"]) {
      expect(readFileSync(join(dir, ignore), "utf8").split("\n")).toContain("borgo-tls.conf");
    }
  });

  test("tls says where the drop-in goes, and names the socket when there is one", () => {
    const plain = quietly(() => deployInit("tls", false, app())).out;
    expect(plain).toContain("/etc/systemd/system/my-app.service.d/tls.conf");
    const beside = quietly(() => deployInit("tls", false, app("", { socket: true }))).out;
    expect(beside).toContain("ListenStream=443");
  });
});

describe("deploy.md prints what deploy init split and tls write", () => {
  const page = readFileSync(join(repoRoot, "docs/deploy.md"), "utf8").replaceAll("\r\n", "\n");
  const blocks = [...page.matchAll(/```(\w+)\n([\s\S]*?)```/g)].map(([, lang, body]) => ({ lang, body }));

  // every value the page prints is the generated one; the page may print less
  const within = (documented: unknown, generated: unknown, at: string): void => {
    if (documented !== null && typeof documented === "object" && !Array.isArray(documented)) {
      expect(typeof generated, at).toBe("object");
      for (const [key, value] of Object.entries(documented)) within(value, (generated as Record<string, unknown>)?.[key], `${at}.${key}`);
      return;
    }
    expect(generated, at).toEqual(documented);
  };

  test("the split block is the generated file", () => {
    const found = blocks.filter((b) => b.lang === "yaml" && b.body.includes("BORGO_LINK_DIR"));
    expect(found).toHaveLength(1);
    const documented = Bun.YAML.parse(found[0].body) as Compose;
    expect(Object.keys(documented.services)).toEqual(["front", "render"]);
    within(documented, parse(splitComposeYml(ctx)), "compose");
    for (const half of ["front", "render"]) {
      for (const key of ["command", "user", "environment", "volumes", "secrets"]) expect(documented.services[half]).toHaveProperty(key);
    }
    expect(documented.volumes.link).toBeDefined();
    expect(documented.secrets.borgo_key).toBeDefined();
  });

  test("the tls block is the generated drop-in", () => {
    const found = blocks.filter((b) => b.lang === "ini" && b.body.includes("BORGO_TLS_CERT"));
    expect(found).toHaveLength(1);
    expect(directives(found[0].body)).toEqual(directives(tlsDropIn(ctx)));
  });

  test("the page names the two commands and the two files", () => {
    for (const said of ["borgo deploy init split", "borgo deploy init tls", "`docker-compose.split.yml`", "`borgo-tls.conf`"]) {
      expect(page.includes(said), said).toBe(true);
    }
  });

  test("the usage line names every target, wherever it is printed", () => {
    const usage = `deploy init <${Object.keys(targets).join("|")}>`;
    for (const file of [
      "docs/deploy.md",
      "packages/borgo/src/cli.ts",
      "packages/borgo/README.md",
      "packages/create-borgo/templates/base/README.md",
      "packages/create-borgo/templates/full/README.md",
      "packages/create-borgo/templates/minimal/README.md",
    ]) {
      expect(readFileSync(join(repoRoot, file), "utf8").includes(usage), file).toBe(true);
    }
  });
});

describe("the port of .env in the tls drop-in", () => {
  const allowed = (text: string) => text.split("\n").filter((line) => line.startsWith("SocketBindAllow="));
  test("is written as a number, never as it was typed", () => {
    expect(allowed(tlsDropIn({ ...ctx, envPort: "080" }))).toEqual(["SocketBindAllow=tcp:443", "SocketBindAllow=tcp:80"]);
    expect(allowed(tlsDropIn({ ...ctx, envPort: "00443" }))).toEqual(["SocketBindAllow=tcp:443"]);
    expect(allowed(tlsDropIn(projectContext(app("PORT=0100\n"))))).toEqual(["SocketBindAllow=tcp:443", "SocketBindAllow=tcp:100"]);
  });
  test("is nothing but one to five digits, whoever calls", () => {
    for (const envPort of ["\n80", " 80", "80 ", "0x50", "-5", "8e1", "80\nExecStartPre=/bin/x", "0", "000000080", "1e2", "\u0668\u0660"]) {
      expect(tlsDropIn({ ...ctx, envPort })).toBe(tlsDropIn(ctx));
    }
  });
  test("a line systemd reads differently adds no port, and the context says so", () => {
    for (const line of ["export PORT=81", "PORT=80 # the old port", 'PORT="80"', "PORT='80'", " PORT=80", "PORT = 80", "PORT=80 "]) {
      const made = projectContext(app(line + "\n"));
      expect(allowed(tlsDropIn(made))).toEqual(["SocketBindAllow=tcp:443"]);
      expect(made.envPortUnread).toBe(true);
    }
    const dir = app("export PORT=81\n");
    expect(quietly(() => deployInit("tls", false, dir)).out).toContain("systemd may read differently");
    const plain = projectContext(app("PORT=80\r\n"));
    expect(plain.envPortUnread).toBeUndefined();
    expect(allowed(tlsDropIn(plain))).toEqual(["SocketBindAllow=tcp:443", "SocketBindAllow=tcp:80"]);
  });
});
