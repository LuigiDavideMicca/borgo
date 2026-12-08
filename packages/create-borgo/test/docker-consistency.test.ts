import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
    const leftOut = dockerfile[0] === "examples" ? "node_modules|api|db|env|main.go" : "node_modules|api|main.go";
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
  expect(text).toContain("node_modules|api|main.go|go.mod|go.sum|Dockerfile|docker-compose.yml|deploy) ;; \\");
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
