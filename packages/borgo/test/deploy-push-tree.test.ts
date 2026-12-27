// What a push takes from the tree and what it will not start: files that hold
// secrets by name or by content, files git does not track, links that lead
// out, a compose file whose data a release folder would lose, a preview that
// would share the site's volumes or name, and a folder that already holds a
// deployment nobody pushed.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { composeFacts } from "../src/deploy-compose";
import { checkLink, parsePushArgv, readTree, resolveTarget, scripts } from "../src/deploy-push";
import { ignoreVerdict, isSecretFile, parseIgnore, sniffSecret } from "../src/deploy-secrets";
import { boxed, git, hasGit, makeBox, sweep, type Box } from "./fixtures-deploy/box";

afterAll(sweep);
setDefaultTimeout(240_000);

const bytes = (text: string) => new TextEncoder().encode(text);
// written in pieces, so that this file is not itself one a scanner stops on
const PEM = ["-----BEGIN", " OPENSSH PRIVATE", " KEY-----"].join("");
const AWS = ["AK", "IA", "IOSFODNN7EXAMPLE"].join("");
const commitAll = (b: Box, message: string) => {
  git(b.app, "add", "-A", "-f");
  git(b.app, "commit", "-q", "-m", message);
};
const compose = (b: Box, text: string) => {
  writeFileSync(join(b.app, "docker-compose.yml"), text);
  commitAll(b, "compose");
};
const BASE = ["services:", "  app:", "    build: .", "    ports:", '      - "3000:3000"'];

describe("a file that holds secrets by its name", () => {
  // (packages) the list of the app's packages and what the app accepts of them are
  // files of the tree: a box that builds without packages.lock.json refuses the build
  test("packages.ts and packages.lock.json travel with the tree, and the lock is no secret", () => {
    const b = makeBox();
    writeFileSync(join(b.app, "packages.ts"), 'import { definePackages } from "borgo-framework";\nexport default definePackages([]);\n');
    writeFileSync(join(b.app, "packages.lock.json"), readFileSync(join(import.meta.dir, "../../../e2e/fixtures/packages/packages.lock.json")));
    commitAll(b, "packages");
    const tree = readTree(b.app);
    expect(tree.files.map((f) => f.path)).toContain("packages.ts");
    expect(tree.files.map((f) => f.path)).toContain("packages.lock.json");
    expect(tree.skipped.map((f) => f.path).filter((path) => path.startsWith("packages"))).toEqual([]);
    expect(tree.secrets).toEqual([]);
  });

  test("the names tools keep sign-ins, keys and data under are never uploaded", () => {
    for (const p of [
      ".env", ".env.production", "config/.env", "prod.env", ".envrc", ".npmrc", "packages/x/.npmrc", ".netrc", "_netrc", ".git-credentials", ".pgpass", ".htpasswd",
      ".aws/credentials", "infra/.aws/config", ".ssh/known_hosts", ".docker/config.json", ".kube/config", ".gnupg/pubring.kbx",
      "id_rsa", "id_ed25519", "id_ed25519_sk", "id_ecdsa_sk", "deploy/id_deploy", "tls.pem", "tls.key", "store.p12", "store.pfx", "release.keystore", "upload.jks",
      "data/app.sqlite", "app.sqlite3", "app.db", "app.db-wal", "app.db-shm", "app.sqlite-journal",
      "service-account.json", "serviceaccount-prod.json", "gcp-credentials.json", "credentials.json", "client_secret_123.json", "secrets.yml", "secret.json",
      "terraform.tfstate", "terraform.tfstate.backup", "prod.tfvars", ".git/config", "vendor/x/.git/HEAD", ".borgo/dev.json", ".borgo/cache/x",
    ]) {
      expect(isSecretFile(p), p).toBe(true);
    }
    for (const p of [
      ".env.example", ".env.sample", "env.ts", "pages/env.tsx", "id_rsa.pub", "id_ed25519_sk.pub", "keys.ts", "public/key.svg", "docker/config.json", "config.json", "db.ts", "database.md",
      "borgo-upgrade.json", "package.json", "tsconfig.json", "secrets.ts", "pages/credentials.tsx", ".gitignore", ".dockerignore", "environment.ts",
    ]) {
      expect(isSecretFile(p), p).toBe(false);
    }
  });

  test("bytes that read as a key are found by kind and line, and the bytes are in neither", () => {
    expect(sniffSecret("a.txt", bytes(`one\ntwo\n${PEM}\nMIIE\n`))).toEqual({ path: "a.txt", line: 3, kind: "a private key" });
    expect(sniffSecret("a.ts", bytes(`const k = "${AWS}";\n`))?.kind).toBe("an AWS access key id");
    expect(sniffSecret("sa.json", bytes('{\n  "type": "service_account",\n  "private_key_id": "x"\n}'))).toEqual({ path: "sa.json", line: 2, kind: "a service account's key file" });
    expect(sniffSecret("t.ts", bytes(`token = "${"gh"}p_${"a".repeat(36)}"`))?.kind).toBe("a GitHub token");
    for (const clean of ["", "-----BEGIN CERTIFICATE-----\nMIIB\n", "-----BEGIN PUBLIC KEY-----", "AKIA is how those ids begin", "export const type = 'service_account_reader';"]) {
      expect(sniffSecret("x", bytes(clean)), clean).toBeNull();
    }
  });

  test(".borgodeployignore keeps more here, and ! ships a file the names would keep", () => {
    const rules = parseIgnore(["# notes stay", "notes/", "*.psd", "/scripts/local.sh", "docs/**/draft-*.md", "!data/seed.sqlite"].join("\n"));
    expect(ignoreVerdict(rules, "notes/a.md")).toBe("ignore");
    expect(ignoreVerdict(rules, "x/notes/a.md")).toBe("ignore");
    expect(ignoreVerdict(rules, "art/hero.psd")).toBe("ignore");
    expect(ignoreVerdict(rules, "scripts/local.sh")).toBe("ignore");
    expect(ignoreVerdict(rules, "x/scripts/local.sh")).toBeNull();
    expect(ignoreVerdict(rules, "docs/a/b/draft-1.md")).toBe("ignore");
    expect(ignoreVerdict(rules, "docs/draft-1.md")).toBe("ignore");
    expect(ignoreVerdict(rules, "data/seed.sqlite")).toBe("ship");
    expect(ignoreVerdict(rules, "data/other.sqlite")).toBeNull();
    expect(ignoreVerdict(rules, "pages/index.tsx")).toBeNull();
  });
});

describe.skipIf(!hasGit)("what travels", () => {
  test("a file git does not track stays here by default - whatever the machine's git is set to show - and is named", () => {
    const b = makeBox();
    writeFileSync(join(b.app, "notes.txt"), "not for the box\n");
    writeFileSync(join(b.app, "local-key.txt"), `${PEM}\n`);
    // the setting that hid untracked files from the dirty check
    git(b.app, "config", "status.showUntrackedFiles", "no");
    const tree = readTree(b.app);
    expect(tree.files.map((f) => f.path)).not.toContain("notes.txt");
    expect(tree.files.map((f) => f.path)).not.toContain("local-key.txt");
    expect(tree.untracked).toEqual(["local-key.txt", "notes.txt"]);
    expect(tree.dirty).toBe(false);
    expect(tree.secrets).toEqual([]);
    // asked for, they travel: by name, and the release is not a commit any more
    const asked = readTree(b.app, { includeUntracked: true });
    expect(asked.shippedUntracked).toEqual(["local-key.txt", "notes.txt"]);
    expect(asked.dirty).toBe(true);
    expect(asked.secrets.map((h) => h.path)).toEqual(["local-key.txt"]);
  });

  test("the files left here by name are named with the reason; one of them is shipped when .borgodeployignore says so", () => {
    const b = makeBox();
    mkdirSync(join(b.app, "data"));
    writeFileSync(join(b.app, "data", "seed.sqlite"), "SQLite format 3\0");
    writeFileSync(join(b.app, ".npmrc"), "//registry.npmjs.org/:_authToken=abc\n");
    writeFileSync(join(b.app, "big.psd"), "x");
    commitAll(b, "more");
    let tree = readTree(b.app);
    expect(tree.skipped.map((s) => s.path)).toEqual([".env", ".npmrc", "data/seed.sqlite"]);
    expect(tree.skipped.find((s) => s.path === ".npmrc")!.why).toContain("sign-ins");
    expect(tree.files.map((f) => f.path)).toContain("big.psd");
    writeFileSync(join(b.app, ".borgodeployignore"), "*.psd\n!data/seed.sqlite\n");
    commitAll(b, "ignore file");
    tree = readTree(b.app);
    expect(tree.files.map((f) => f.path)).toContain("data/seed.sqlite");
    expect(tree.files.map((f) => f.path)).not.toContain("big.psd");
    expect(tree.skipped).toContainEqual({ path: "big.psd", why: ".borgodeployignore" });
    expect(tree.skipped.map((s) => s.path)).toContain(".npmrc");
  });

  test.skipIf(process.platform === "win32")("a link is taken only when it names a file of the tree, reached through no other link", () => {
    const b = makeBox();
    const root = resolve(b.app);
    // a folder beside the app whose name begins with the app's
    mkdirSync(`${b.app}-evil`);
    writeFileSync(join(`${b.app}-evil`, "x"), "");
    expect(() => checkLink(root, "pages/out", "../../app-evil/x")).toThrow(/BORGO_E8010/);
    expect(() => checkLink(root, "out", "../app-evil/x")).toThrow(/BORGO_E8010/);
    expect(() => checkLink(root, "out", "/etc/passwd")).toThrow(/BORGO_E8010/);
    expect(() => checkLink(root, "out", "..")).toThrow(/BORGO_E8010/);
    // inside the tree: taken
    checkLink(root, "pages/home.tsx", "index.tsx");
    checkLink(root, "pages/pkg.json", "../package.json");
    // through another link: refused, whichever of the two it is
    symlinkSync("pages", join(b.app, "alias"));
    expect(() => checkLink(root, "via", "alias/index.tsx")).toThrow(/BORGO_E8010/);
    expect(() => checkLink(root, "again", "alias")).toThrow(/BORGO_E8010/);
    expect(() => checkLink(root, "alias/inner", "index.tsx")).toThrow(/BORGO_E8010/);
    symlinkSync("index.tsx", join(b.app, "pages", "home.tsx"));
    commitAll(b, "links");
    expect(readTree(b.app).files.find((f) => f.path === "pages/home.tsx")!.link).toBe("index.tsx");
    symlinkSync("../app-evil/x", join(b.app, "leak"));
    commitAll(b, "leak");
    expect(() => readTree(b.app)).toThrow(/BORGO_E8010/);
  });

  // the test above cannot make its links on Windows; a junction can be made
  // there without a privilege and is a link to lstat, so this one runs on
  // every system (elsewhere "junction" is ignored and the link is a plain one)
  test("a link reached through a folder that is itself a link is refused, on every system", () => {
    const b = makeBox();
    const root = resolve(b.app);
    symlinkSync(join(root, "pages"), join(root, "alias"), "junction");
    // the folder on the way to the target, the target itself, and the folder the link sits in
    expect(() => checkLink(root, "via", "alias/index.tsx")).toThrow(/BORGO_E8010/);
    expect(() => checkLink(root, "again", "alias")).toThrow(/BORGO_E8010/);
    expect(() => checkLink(root, "alias/inner", "index.tsx")).toThrow(/BORGO_E8010/);
    // and what is not there is still no refusal: a link to nothing names nothing
    checkLink(root, "pages/gone.tsx", "nowhere/at-all.tsx");
    checkLink(root, "nofolder/deep/link.tsx", "../../pages/index.tsx");
  });

  test("the containment is the folder with its separator, on every system", () => {
    const b = makeBox();
    const root = resolve(b.app);
    mkdirSync(`${b.app}-evil`);
    expect(() => checkLink(root, "out", "../app-evil/x")).toThrow(/BORGO_E8010/);
    expect(() => checkLink(root, "a/b/out", "../../../app-evil")).toThrow(/BORGO_E8010/);
    checkLink(root, "a/b/in", "../../pages/index.tsx");
  });
});

describe("the compose file, read before it is sent", () => {
  test("a writable mount beside the file is found; a named volume, an absolute path and a read-only file are not", () => {
    const facts = composeFacts(
      [
        ...BASE,
        "    volumes:",
        "      - ./data:/data",
        "      - uploads:/uploads",
        "      - /srv/shared:/shared",
        "      - ./Caddyfile:/etc/caddy/Caddyfile:ro",
        "      - cache/x:/cache",
        "      - type: bind",
        "        source: ./logs",
        "        target: /logs",
        "      - type: bind",
        "        source: ./conf",
        "        target: /conf",
        "        read_only: true",
        "      - /tmp/anon",
        "volumes:",
        "  uploads:",
      ].join("\n"),
    );
    expect(facts.app).toEqual({ service: "app", containerPort: 3000 });
    expect(facts.relativeBinds).toEqual(["services.app.volumes: ./data:/data", "services.app.volumes: cache/x:/cache", "services.app.volumes: bind ./logs -> /logs"]);
    expect(facts.shared).toEqual(["services.app.volumes: /srv/shared:/shared - a folder of the box, the same for the site and the copy"]);
  });

  test("what two copies of the file would have in common is found", () => {
    const facts = composeFacts(
      [
        "services:",
        "  app:",
        "    build: .",
        "    container_name: site",
        "    env_file: /srv/my-app/.env",
        "    ports:",
        '      - "3000:3000"',
        "    volumes:",
        "      - data:/data",
        "      - pg:/pg",
        "      - ${DATA_DIR}:/x",
        "      - /srv/../etc:/etc2:ro",
        "  db:",
        "    image: postgres",
        "    volumes_from:",
        "      - app",
        "volumes:",
        "  data:",
        "    external: true",
        "  pg:",
        "    name: site_pg",
        "  nfs:",
        "    driver_opts:",
        "      device: /mnt/site",
      ].join("\n"),
    );
    const text = facts.shared.join("\n");
    for (const piece of ["container_name: site", "env_file: /srv/my-app/.env", "${DATA_DIR}:/x", "/srv/../etc:/etc2:ro", "volumes_from", "volumes.data.external", "volumes.pg.name: site_pg", "driver_opts.device: /mnt/site"]) {
      expect(text, piece).toContain(piece);
    }
    expect(composeFacts(`${BASE.join("\n")}\n    volumes:\n      - data:/data\nvolumes:\n  data:\n`).shared).toEqual([]);
    expect(composeFacts("include:\n  - other.yml\nservices: {}\n").opaque.length).toBe(1);
    expect(composeFacts(": not yaml: [").opaque.length).toBe(1);
  });
});

describe.skipIf(!hasGit)("what a push will not start", () => {
  const options = (b: Box, argv: string[] = []) => {
    const parsed = parsePushArgv(["deploy@box.test", "--path", b.path, ...argv]);
    if (!parsed.ok) throw new Error(parsed.reason);
    return parsed.options;
  };

  test("a compose file that keeps the app's data beside itself: refused, with the two ways out named", () => {
    const b = makeBox();
    compose(b, [...BASE, "    volumes:", "      - ./data:/data", ""].join("\n"));
    expect(() => resolveTarget(options(b), b.app, "my-app")).toThrow(/BORGO_E8016/);
    try {
      resolveTarget(options(b), b.app, "my-app");
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain("./data:/data");
      expect(message).toContain("named volume");
      expect(message).toContain(`${b.path}/data:/data`);
    }
    // --list, --rollback and --unlock still work on a box whose tree says this
    resolveTarget(options(b, ["--list"]), b.app, "my-app");
    resolveTarget(options(b, ["--rollback"]), b.app, "my-app");
    // read only, it is a file of the release
    compose(b, [...BASE, "    volumes:", "      - ./Caddyfile:/etc/caddy/Caddyfile:ro", "      - data:/data", "volumes:", "  data:", ""].join("\n"));
    expect(resolveTarget(options(b), b.app, "my-app").project).toBe("my-app");
  });

  test("a preview that would share a volume, a folder, a name or a file of secrets with the site: refused", () => {
    const b = makeBox();
    const preview = ["--preview", "pr-42", "--preview-port", "3101"];
    for (const [extra, piece] of [
      [["    volumes:", "      - data:/data", "volumes:", "  data:", "    external: true"], "volumes.data.external"],
      [["    volumes:", "      - data:/data", "volumes:", "  data:", "    name: site_data"], "volumes.data.name: site_data"],
      [["    volumes:", "      - /srv/my-app/data:/data"], "/srv/my-app/data:/data"],
      [["    container_name: site"], "container_name: site"],
      [["    env_file: /srv/my-app/.env"], "env_file: /srv/my-app/.env"],
    ] as const) {
      compose(b, [...BASE, ...extra, ""].join("\n"));
      // the site itself is pushed as before
      expect(resolveTarget(options(b), b.app, "my-app").project).toBe("my-app");
      let message = "";
      try {
        resolveTarget(options(b, preview), b.app, "my-app");
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, piece).toContain("BORGO_E8015");
      expect(message, piece).toContain(piece);
    }
    compose(b, [...BASE, "    volumes:", "      - data:/data", "volumes:", "  data:", ""].join("\n"));
    expect(resolveTarget(options(b, preview), b.app, "my-app").project).toBe("my-app-preview-pr-42");
  });

  test("a preview's project is never cut to fit: 63 characters pass, 64 are refused, and no preview is the site's project", () => {
    const b = makeBox();
    // "-preview-" is 9: a project of 23 and a preview of 31 make 63
    const p23 = "a".repeat(23);
    const fits = resolveTarget(options(b, ["--project", p23, "--preview", "b".repeat(31), "--preview-port", "3101"]), b.app, "my-app");
    expect(fits.project).toBe(`${p23}-preview-${"b".repeat(31)}`);
    expect(fits.project.length).toBe(63);
    expect(() => resolveTarget(options(b, ["--project", `${p23}a`, "--preview", "b".repeat(31), "--preview-port", "3101"]), b.app, "my-app")).toThrow(/BORGO_E8003/);
    // the collision the cut made: a site project of 63 and any preview were one project
    const p63 = "c".repeat(63);
    expect(resolveTarget(options(b, ["--project", p63]), b.app, "my-app").project).toBe(p63);
    expect(() => resolveTarget(options(b, ["--project", p63, "--preview", "x", "--preview-port", "3101"]), b.app, "my-app")).toThrow(/BORGO_E8003/);
    expect(() => resolveTarget(options(b, ["--project", "c".repeat(64)]), b.app, "my-app")).toThrow(/BORGO_E8003/);
    // two previews that differ only past the old cut are two projects, or refused: never one
    const long = "d".repeat(40);
    for (const name of ["pr-1", "pr-2"]) expect(resolveTarget(options(b, ["--project", long, "--preview", name, "--preview-port", "3101"]), b.app, "my-app").project).toBe(`${long}-preview-${name}`);
    expect(() => resolveTarget(options(b, ["--project", long, "--preview", "e".repeat(20), "--preview-port", "3101"]), b.app, "my-app")).toThrow(/BORGO_E8003/);
  });

  test("--preview-env is a plain path of the box, and only a preview's", () => {
    const b = makeBox();
    const preview = ["--preview", "pr-42", "--preview-port", "3101"];
    expect(resolveTarget(options(b, [...preview, "--preview-env", "/srv/my-app/preview.env"]), b.app, "my-app").envFile).toBe("/srv/my-app/preview.env");
    for (const bad of ["preview.env", "/srv/x; rm -rf /", "/srv/$(id)", "/srv/../etc/passwd", "/srv/a b"]) {
      expect(() => resolveTarget(options(b, [...preview, "--preview-env", bad]), b.app, "my-app"), bad).toThrow(/BORGO_E8003/);
    }
    expect(parsePushArgv(["box", "--preview-env", "/srv/x.env"]).ok).toBe(false);
  });
});

describe.skipIf(!boxed)("a push, with those rules, against the box", () => {
  test("a tracked file whose bytes read as a key stops the push before a connection; the dry run names it; the flag passes it", async () => {
    const b = makeBox();
    writeFileSync(join(b.app, "deploy_key.txt"), `a key\n${PEM}\nabc\n`);
    writeFileSync(join(b.app, "settings.ts"), `export const id = "${AWS}";\n`);
    commitAll(b, "oops");
    const r = await b.push();
    expect(r.error?.code).toBe("BORGO_E8014");
    expect(r.error!.message).toContain("deploy_key.txt:2  a private key");
    expect(r.error!.message).toContain("settings.ts:1  an AWS access key id");
    expect(r.error!.message).not.toContain(AWS);
    expect(r.error!.message).toContain("--allow-secrets-in-tree");
    expect(b.sshLog()).toEqual([]);
    const dry = await b.push({ dryRun: true });
    expect(dry.out).toContain("reads as a secret: deploy_key.txt:2  a private key");
    expect(dry.out).toContain("BORGO_E8014");
    expect(dry.out).not.toContain(AWS);
    // named in .borgodeployignore, a file stays here and the push goes
    writeFileSync(join(b.app, ".borgodeployignore"), "deploy_key.txt\nsettings.ts\n");
    commitAll(b, "ignore");
    const ok = await b.push();
    expect(ok.error?.message).toBeUndefined();
    const release = join(b.box, "srv", "my-app", "releases", b.read("current"));
    expect(existsSync(join(release, "deploy_key.txt"))).toBe(false);
    expect(ok.out).toContain("never uploaded: deploy_key.txt  (.borgodeployignore)");
    // told to, it ships them
    writeFileSync(join(b.app, ".borgodeployignore"), "");
    commitAll(b, "no ignore");
    const told = await b.push({ allowSecretsInTree: true });
    expect(told.code).toBe(0);
    expect(existsSync(join(b.box, "srv", "my-app", "releases", b.read("current"), "deploy_key.txt"))).toBe(true);
  });

  test("untracked files do not ride along: not with --allow-dirty, not when git is set to hide them - only with --include-untracked, by name, in a release marked dirty", async () => {
    const b = makeBox();
    writeFileSync(join(b.app, "scratch.txt"), "local\n");
    mkdirSync(join(b.app, ".aws"));
    writeFileSync(join(b.app, ".aws", "credentials"), "[default]\n");
    git(b.app, "config", "status.showUntrackedFiles", "no");
    const dry = await b.push({ dryRun: true });
    expect(dry.out).toContain("not uploaded, git does not track it: scratch.txt");
    expect(dry.out).toContain("--include-untracked");
    const plain = await b.push({ allowDirty: true });
    expect(plain.code).toBe(0);
    let id = b.read("current");
    expect(id.endsWith("-dirty")).toBe(false);
    expect(existsSync(join(b.box, "srv", "my-app", "releases", id, "scratch.txt"))).toBe(false);
    expect(plain.out).toContain("not uploaded, git does not track it: scratch.txt");
    // asked for: refused without --allow-dirty, since the release is no commit
    expect((await b.push({ includeUntracked: true })).error?.code).toBe("BORGO_E8002");
    const asked = await b.push({ includeUntracked: true, allowDirty: true });
    expect(asked.code).toBe(0);
    id = b.read("current");
    expect(id.endsWith("-dirty")).toBe(true);
    expect(asked.out).toContain("uploaded though git does not track it (--include-untracked): scratch.txt");
    expect(existsSync(join(b.box, "srv", "my-app", "releases", id, "scratch.txt"))).toBe(true);
    // and a file that holds secrets by its name stays here even then
    expect(existsSync(join(b.box, "srv", "my-app", "releases", id, ".aws"))).toBe(false);
    expect(asked.out).toContain("never uploaded: .aws/credentials");
  });

  test("a folder that already holds a deployment nobody pushed is not taken over unless told, and says what it found", async () => {
    const b = makeBox();
    // a tree copied by hand, as the README's rsync leaves it
    mkdirSync(join(b.box, "srv", "my-app"), { recursive: true });
    writeFileSync(join(b.box, "srv", "my-app", "docker-compose.yml"), "services: {}\n");
    writeFileSync(join(b.box, "srv", "my-app", "package.json"), "{}\n");
    const dry = await b.push({ dryRun: true }, { FAKE_PS: "2" });
    expect(dry.out).toContain("already holds a deployment this command did not make");
    expect(dry.out).toContain("docker-compose.yml, package.json in the folder itself");
    expect(dry.out).toContain("2 running containers of compose project my-app");
    expect(dry.out).toContain("BORGO_E8017");
    const refused = await b.push({}, { FAKE_PS: "2" });
    expect(refused.error?.code).toBe("BORGO_E8017");
    expect(refused.error!.message).toContain("--adopt");
    expect(existsSync(join(b.box, "srv", "my-app", "releases")) && readFileSync(join(b.box, "srv", "my-app", "docker-compose.yml"), "utf8")).toBe("services: {}\n");
    expect(existsSync(join(b.box, "srv", "my-app", "current"))).toBe(false);
    expect(existsSync(join(b.box, "srv", "my-app", ".deploy-lock"))).toBe(false);
    expect(b.dockerLog().some((l) => l.includes(" up ") || l.includes(" build"))).toBe(false);
    // running containers of the project alone are enough: another app under the same name
    const bare = makeBox();
    expect((await bare.push({}, { FAKE_PS: "1" })).error?.code).toBe("BORGO_E8017");
    // told to, it goes, and says what it took over
    const adopted = await b.push({ adopt: true }, { FAKE_PS: "2" });
    expect(adopted.error?.message).toBeUndefined();
    expect(adopted.out).toContain("--adopt:");
    expect(adopted.out).toContain("docker-compose.yml, package.json");
    // the old files are left where they were, and the next push asks nothing
    expect(existsSync(join(b.box, "srv", "my-app", "package.json"))).toBe(true);
    git(b.app, "commit", "-q", "--allow-empty", "-m", "again");
    expect((await b.push({}, { FAKE_PS: "2" })).code).toBe(0);
  });

  test("a preview gets an environment of its own and nothing of the site's; --preview-env names another file, which must be there", async () => {
    const b = makeBox();
    mkdirSync(join(b.box, "srv", "my-app"), { recursive: true });
    writeFileSync(join(b.box, "srv", "my-app", ".env"), "DATABASE_URL=postgres://the-site-database\nSESSION_SECRET=the-site-secret-0123456789abcdef0123\n");
    const r = await b.push({ preview: "pr-42", previewPort: 3101 });
    expect(r.error?.message).toBeUndefined();
    expect(r.out).toContain("nothing of the site's .env");
    for (const line of b.dockerLog()) expect(line).not.toContain(`--env-file ${b.path}/.env`);
    expect(readFileSync(join(b.box, "srv", "my-app", "previews", "pr-42", ".env"), "utf8")).not.toContain("the-site");
    // another file, by name: refused while it is not there, with the lock given back and no release left
    const missing = await b.push({ preview: "pr-43", previewPort: 3102, previewEnv: `${b.path}/pr-43.env` });
    expect(missing.error?.code).toBe("BORGO_E8015");
    expect(existsSync(join(b.box, "srv", "my-app", "previews", "pr-43", ".deploy-lock"))).toBe(false);
    expect(existsSync(join(b.box, "srv", "my-app", "previews", "pr-43", "current"))).toBe(false);
    writeFileSync(join(b.box, "srv", "my-app", "pr-43.env"), "DATABASE_URL=postgres://a-copy\n");
    const given = await b.push({ preview: "pr-43", previewPort: 3102, previewEnv: `${b.path}/pr-43.env` });
    expect(given.error?.message).toBeUndefined();
    expect(b.dockerLog().at(-1)).toContain(`--env-file ${b.path}/pr-43.env -p my-app-preview-pr-43`);
    expect(existsSync(join(b.box, "srv", "my-app", "previews", "pr-43", ".env"))).toBe(false);
    // the site's own file can be named, and then it is said aloud
    const site = await b.push({ preview: "pr-44", previewPort: 3103, previewEnv: `${b.path}/.env` });
    expect(site.code).toBe(0);
    expect(site.out).toContain("that is the site's own file");
  });

  test("taking a preview away removes the volumes its own project made and no other, and never asks compose to", async () => {
    const b = makeBox();
    expect((await b.push({ preview: "pr-42", previewPort: 3101 })).code).toBe(0);
    writeFileSync(b.env.FAKE_VOLUMES!.replace(/^\/([a-z])\//, "$1:/"), "my-app my-app_data\nmy-app-preview-pr-42 my-app-preview-pr-42_data\nmy-app-preview-pr-4 other_data\n");
    const gone = await b.push({ preview: "pr-42", remove: true });
    expect(gone.error?.message).toBeUndefined();
    const all = b.dockerAll();
    expect(all.some((l) => l.includes("docker volume rm my-app-preview-pr-42_data"))).toBe(true);
    expect(all.some((l) => l.includes("volume rm my-app_data") || l.includes("volume rm other_data"))).toBe(false);
    expect(all.some((l) => / down\b.*(-v|--volumes)\b/.test(l))).toBe(false);
    expect(scripts.removePreview(resolveTarget(b.options({ preview: "pr-42", remove: true }), b.app, "my-app"))).not.toMatch(/down[^\n]*-v/);
    expect(existsSync(join(b.box, "srv", "my-app", "previews", "pr-42"))).toBe(false);
  });
});
