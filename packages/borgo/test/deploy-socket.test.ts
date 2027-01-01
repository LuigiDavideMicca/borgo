import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deployInit, projectContext, socketUnit, systemdUnit, targets } from "../src/deploy";

// `borgo deploy init socket`: the .socket unit that keeps the public port open
// while the service restarts, and the service unit that goes with it

const ctx = { name: "my-app", port: "3000", apiPort: "3501" };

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

const app = (env = ""): string => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-socket-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "my-app" }));
  if (env) writeFileSync(join(dir, ".env"), env);
  return dir;
};

// what a unit sets, without what it says about it
const directives = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));

const section = (unit: string, name: string) => {
  const lines = directives(unit);
  const from = lines.indexOf(`[${name}]`);
  expect(from).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => l.startsWith("["));
  return to < 0 ? rest : rest.slice(0, to);
};

describe("the socket unit", () => {
  test("one tcp stream socket on the app's port, started with the sockets", () => {
    const unit = socketUnit(ctx);
    expect(section(unit, "Socket")).toEqual(["ListenStream=3000"]);
    expect(section(unit, "Install")).toEqual(["WantedBy=sockets.target"]);
    expect(section(unit, "Unit").some((l) => l.startsWith("Description="))).toBe(true);
  });

  // what the front refuses on descriptor 3 (BORGO_E3130, BORGO_E3132): more
  // than one socket, a connection per process, anything that is not tcp
  test("nothing the front refuses", () => {
    const set = directives(socketUnit(ctx));
    expect(set.filter((l) => l.startsWith("Listen"))).toHaveLength(1);
    expect(set.some((l) => /^(Accept|ListenDatagram|ListenSequentialPacket|ListenFIFO|Service)=/.test(l))).toBe(false);
  });

  test("the port is the app's own, from its .env", () => {
    expect(socketUnit(projectContext(app("PORT=8443\n")))).toContain("ListenStream=8443");
  });

  test("it carries no key", () => {
    const secret = "k".repeat(48);
    expect(socketUnit(projectContext(app(`SESSION_SECRET=${secret}\n`)))).not.toContain(secret);
  });
});

describe("the service that goes with a socket", () => {
  test("without a socket unit the service is the one it was", () => {
    const unit = systemdUnit(ctx);
    expect(unit).toBe(systemdUnit({ ...ctx, socket: false }));
    expect(unit).not.toContain(".socket");
    expect(unit).toContain("ExecStart=/usr/local/bin/bun run start");
  });

  test("with one it needs the socket and starts after it", () => {
    const unit = section(systemdUnit({ ...ctx, socket: true }), "Unit");
    expect(unit).toContain("Requires=my-app.socket");
    expect(unit.find((l) => l.startsWith("After="))?.split("=")[1].split(" ")).toContain("my-app.socket");
  });

  // systemd names the process it starts in LISTEN_PID, and borgo takes the
  // socket only as that process (BORGO_E3131): `bun run start` is a process
  // of its own that starts `borgo start` as a child, and the socket would be
  // refused. The service started on a socket is borgo itself
  test("with one nothing stands between systemd and borgo start", () => {
    const service = section(systemdUnit({ ...ctx, socket: true }), "Service");
    const exec = service.filter((l) => l.startsWith("ExecStart="));
    expect(exec).toEqual(["ExecStart=/usr/local/bin/bun /srv/my-app/node_modules/.bin/borgo start"]);
    expect(service.some((l) => /bun run\b/.test(l))).toBe(false);
  });

  test("the hardening and the environment are the same either way", () => {
    const keep = (unit: string) => section(unit, "Service").filter((l) => !l.startsWith("ExecStart="));
    expect(keep(systemdUnit({ ...ctx, socket: true }))).toEqual(keep(systemdUnit(ctx)));
  });
});

describe("deploy init socket", () => {
  test("is a target, and writes borgo.socket", () => {
    expect(Object.keys(targets)).toContain("socket");
    const dir = app();
    expect(quietly(() => deployInit("socket", false, dir)).value).toBe(0);
    expect(readFileSync(join(dir, "borgo.socket"), "utf8")).toBe(socketUnit(projectContext(dir)));
  });

  test("the usage names it", () => {
    expect(quietly(() => deployInit(undefined, false, app())).out).toContain("socket");
  });

  test("refuses to overwrite without --force", () => {
    const dir = app();
    quietly(() => deployInit("socket", false, dir));
    expect(quietly(() => deployInit("socket", false, dir)).value).toBe(1);
    expect(quietly(() => deployInit("socket", true, dir)).value).toBe(0);
  });

  test("the unit is deployment-local, as the service is", () => {
    const dir = app();
    quietly(() => deployInit("socket", false, dir));
    for (const ignore of [".gitignore", ".dockerignore"]) {
      expect(readFileSync(join(dir, ignore), "utf8").split("\n")).toContain("borgo.socket");
    }
  });

  test("the socket first: the service written after it is the one for a socket", () => {
    const dir = app();
    quietly(() => deployInit("socket", false, dir));
    quietly(() => deployInit("systemd", false, dir));
    const service = readFileSync(join(dir, "borgo.service"), "utf8");
    expect(service).toBe(systemdUnit({ ...projectContext(dir), socket: true }));
    expect(service).toContain("Requires=my-app.socket");
  });

  // a service written before the socket is not rewritten behind the
  // operator's back: it may have been edited. It is said, with the command
  test("the service first: it is left as it is, and the command that rewrites it is printed", () => {
    const dir = app();
    quietly(() => deployInit("systemd", false, dir));
    const before = readFileSync(join(dir, "borgo.service"), "utf8");
    const { value, out } = quietly(() => deployInit("socket", false, dir));
    expect(value).toBe(0);
    expect(readFileSync(join(dir, "borgo.service"), "utf8")).toBe(before);
    expect(out).toContain("borgo deploy init systemd --force");
  });

  test("with the service already written for a socket nothing more is asked", () => {
    const dir = app();
    quietly(() => deployInit("socket", false, dir));
    quietly(() => deployInit("systemd", false, dir));
    expect(quietly(() => deployInit("socket", true, dir)).out).not.toContain("--force");
  });

  test("no service yet: the next step names the command that writes it", () => {
    const dir = app();
    expect(existsSync(join(dir, "borgo.service"))).toBe(false);
    expect(quietly(() => deployInit("socket", false, dir)).out).toContain("borgo deploy init systemd");
  });
});

describe("deploy.md prints what deploy init socket writes", () => {
  const page = readFileSync(join(repoRoot, "docs/deploy.md"), "utf8").replaceAll("\r\n", "\n");
  const blocks = [...page.matchAll(/```(\w+)\n([\s\S]*?)```/g)].map(([, lang, body]) => ({ lang, body }));

  test("the socket block is the generated unit", () => {
    const found = blocks.filter((b) => b.lang === "ini" && b.body.includes("ListenStream="));
    expect(found).toHaveLength(1);
    const unit = socketUnit(ctx);
    for (const line of directives(found[0].body)) expect(unit).toContain(line);
  });

  test("the page names the command, and the start line of a service on a socket", () => {
    expect(page.includes("borgo deploy init socket")).toBe(true);
    expect(page.includes("node_modules/.bin/borgo start")).toBe(true);
  });

  test("the usage line on the page names every target", () => {
    expect(page.includes(`borgo deploy init <${Object.keys(targets).join("|")}>`)).toBe(true);
  });
});
