import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// how a template's image takes the routes of api/*.ts and leaves Go's files
const ROUTES = "        api) for r in api/*.ts; do [ ! -f \"$r\" ] || { mkdir -p /out/api && cp \"$r\" /out/api/; }; done ;; \\\n";

const root = join(import.meta.dir, "..", "..", "..");
const read = (...p: string[]) => readFileSync(join(root, ...p), "utf8").replaceAll("\r\n", "\n");

// the ENV line of a Dockerfile's runtime stage, as name -> value
function dockerEnv(dockerfile: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of dockerfile.split("\n").filter((l) => l.startsWith("ENV "))) {
    for (const pair of line.slice(4).trim().split(/\s+/)) {
      const [name, ...value] = pair.split("=");
      out[name!] = value.join("=");
    }
  }
  return out;
}

// what an app keeps must land on the volume compose mounts at /data, and
// the image and compose must name the same file: a Dockerfile that drifted
// to /app/app.db left a plain docker run unable to open the database, and
// passed every test there was (found by the verifier of phase 6)
for (const [name, dir, keeps] of [
  ["the full template", ["packages", "create-borgo", "templates", "full"], ["DB_PATH"]],
  ["examples/tasks", ["examples", "tasks"], ["DB_PATH", "UPLOADS_DIR"]],
] as const) {
  test(`${name}: what it keeps lives on the /data volume, named alike by the image and compose`, () => {
    const env = dockerEnv(read(...dir, "Dockerfile"));
    const compose = Bun.YAML.parse(read(...dir, "docker-compose.yml")) as {
      services: { app: { environment: Record<string, string>; volumes: string[] } };
    };
    for (const variable of keeps) {
      expect(env[variable], variable).toStartWith("/data/");
      const fromCompose = compose.services.app.environment[variable];
      if (fromCompose !== undefined) expect(fromCompose, variable).toBe(env[variable]);
    }
    expect(compose.services.app.volumes).toContain("data:/data");
  });
}

// every image boots the render service, which imports middleware.ts when
// the app has one: an image that left it out built clean and exited at
// start (found by the verifier of phase 6); /data/uploads is the image's,
// so a volume there is writable
for (const dockerfile of [
  ["packages", "create-borgo", "templates", "base", "Dockerfile"],
  ["packages", "create-borgo", "templates", "full", "Dockerfile"],
  ["packages", "create-borgo", "templates", "minimal", "Dockerfile"],
  ["examples", "tasks", "Dockerfile"],
]) {
  test(`${dockerfile.join("/")} copies middleware.ts and owns /data/uploads`, () => {
    const text = read(...dockerfile);
    // copied by what is left out: a list of what to take went stale the day
    // an app added a directory, and middleware.ts, then i18n.ts and
    // redirects.ts, were files it forgot. Nothing of the app is named here.
    // The example also leaves its go packages db/ and env/ behind
    expect(text).not.toContain("for d in islands");
    const leftOut = dockerfile[0] === "examples" ? "node_modules|api|db|env|main.go" : "node_modules|main.go";
    // of api/ the routes written in TypeScript, which the render service runs; the example has none
    expect(text.includes(ROUTES)).toBe(dockerfile[0] !== "examples");
    expect(text).toContain(`${leftOut}|go.mod|go.sum|Dockerfile|docker-compose.yml) ;; \\`);
    expect(text).toContain("*) cp -r \"$f\" /out/ ;; \\");
    expect(text).toContain("RUN mkdir -p /data/uploads && chown -R bun:bun /data");
    // the build's cache of image sizes: what it holds is in public/assets already
    expect(text).toContain(" && rm -rf /out/.borgo/cache \\");
  });
}

// the site template keeps nothing, so its image has no /data: what it shares
// with the others is the copy by what is left out, middleware.ts and
// theme.ts included, and a compose file that refuses to start without the
// address the sitemap, the feed and the cards are written under
test("templates/site/Dockerfile copies by exclusion and keeps nothing, and compose asks for BORGO_ORIGIN", () => {
  const text = read("packages", "create-borgo", "templates", "site", "Dockerfile");
  expect(text).not.toContain("for d in islands");
  expect(text).toContain(ROUTES);
  expect(text).toContain("node_modules|main.go|go.mod|go.sum|Dockerfile|docker-compose.yml|deploy) ;; \\");
  expect(text).toContain("*) cp -r \"$f\" /out/ ;; \\");
  expect(text).toContain(" && rm -rf /out/.borgo/cache \\");
  expect(text).not.toContain("/data");
  const compose = Bun.YAML.parse(read("packages", "create-borgo", "templates", "site", "docker-compose.yml")) as {
    services: { app: { environment: Record<string, string>; volumes?: string[] } };
  };
  expect(compose.services.app.environment.BORGO_ORIGIN).toStartWith("${BORGO_ORIGIN:?");
  expect(compose.services.app.volumes).toBeUndefined();
  // .env stays out of the image, and .env.example with it
  const ignore = read("packages", "create-borgo", "templates", "site", "dockerignore").split("\n");
  expect(ignore).toContain(".env");
  expect(ignore).toContain(".env.*");
});

// the site is reached through the proxy in front, which adds tls, cuts the
// log down and writes the visitor's address from the peer: published on
// every interface, a request straight to :3000 skipped all of it. And the
// image installs what the lockfile names
test("templates/site publishes on loopback only and installs from the lockfile", () => {
  const compose = Bun.YAML.parse(read("packages", "create-borgo", "templates", "site", "docker-compose.yml")) as {
    services: { app: { ports: string[] } };
  };
  expect(compose.services.app.ports).toEqual(["127.0.0.1:3000:3000"]);
  const text = read("packages", "create-borgo", "templates", "site", "Dockerfile");
  expect(text).toContain("RUN bun install --frozen-lockfile\n");
  expect(text).toContain("bun install --production --frozen-lockfile");
  const caddy = read("packages", "create-borgo", "templates", "site", "deploy", "Caddyfile");
  for (const header of ["Cookie", "Authorization", "X-Forwarded-For", "Forwarded", "X-Real-IP", "CF-Connecting-IP", "True-Client-IP"]) {
    expect(caddy, header).toContain(`request>headers>${header} delete`);
  }
});

// the build has compiled the stylesheet: sass-embedded, one binary for each C
// library, and what only it depends on were 54 MB of the 65 of node_modules.
// Run on a tree and not read: what another package names must stay
const sh = Bun.which("sh") ?? Bun.which("bash");
for (const name of ["base", "full", "minimal", "site"]) {
  test.skipIf(!sh)(`templates/${name}/Dockerfile leaves the sass compiler out of the image, and nothing the app names`, () => {
    const text = read("packages", "create-borgo", "templates", name, "Dockerfile");
    const at = text.indexOf("rm -rf node_modules/sass-embedded*");
    expect(at).toBeGreaterThan(text.indexOf("bun install --production"));
    const script = text.slice(at, text.indexOf("done\n", at) + 4);
    const dir = mkdtempSync(join(tmpdir(), "borgo-image-"));
    try {
      const put = (path: string, pkg: object) => {
        mkdirSync(join(dir, path), { recursive: true });
        writeFileSync(join(dir, path, "package.json"), JSON.stringify(pkg, null, 2));
      };
      put(".", { dependencies: { "borgo-framework": "1.6.0", react: "19.3.0" } });
      put("node_modules/borgo-framework", { name: "borgo-framework", dependencies: { "sass-embedded": "^2.2.0" } });
      put("node_modules/react", { name: "react" });
      for (const p of ["sass-embedded", "sass-embedded-linux-x64", "sass-embedded-linux-musl-x64", "colorjs.io", "rxjs", "immutable", "@bufbuild/protobuf"]) put(`node_modules/${p}`, { name: p });
      // the app's own, that uses one of them
      put("node_modules/store", { name: "store", dependencies: { immutable: "^5.0.0" } });
      const ran = Bun.spawnSync([sh!, "-c", `set -e\n${script}`], { cwd: dir, stderr: "pipe" });
      expect(ran.stderr.toString()).toBe("");
      expect(ran.exitCode).toBe(0);
      expect(readdirSync(join(dir, "node_modules")).sort()).toEqual(["@bufbuild", "borgo-framework", "immutable", "react", "store"]);
      expect(readdirSync(join(dir, "node_modules", "@bufbuild"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// since 2.0 every compose file borgo hands out publishes on this machine
// alone - the templates, the example, as `borgo deploy init compose` and the
// split do - and says in a comment the one line that opens it to every
// interface. One that drifted back would be an app reachable around its proxy
for (const dir of [
  ["packages", "create-borgo", "templates", "base"],
  ["packages", "create-borgo", "templates", "full"],
  ["packages", "create-borgo", "templates", "minimal"],
  ["examples", "tasks"],
]) {
  test(`${dir.at(-1)}: the port is published on loopback only, and the file says how to open it`, () => {
    const text = read(...dir, "docker-compose.yml");
    const compose = Bun.YAML.parse(text) as { services: { app: { ports: string[] } } };
    expect(compose.services.app.ports).toEqual(["127.0.0.1:3000:3000"]);
    expect(text).toContain('"3000:3000"');
    expect(text).toContain("every interface");
  });
}
