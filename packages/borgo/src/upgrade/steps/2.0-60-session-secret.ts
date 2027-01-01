// An app that uses sessions refuses a production boot without SESSION_SECRET
// since 2.0. A key is not something a command writes into a deployment: this
// step only says where the app uses sessions, and which tests boot the app
// without the key.
import type { Finding, Step } from "../../upgrade";

const SESSION_NAMES = ["SetSession", "GetSession", "Authed", "Auth", "Signup", "CheckSession"];
const BOOT_NAMES = ["ServeContext", "CheckEnv"];
const SESSION_MODULES = /\/(oidc|saml|ldap)(?:\/v\d+)?$/;

const step: Step = {
  id: "2.0/session-secret",
  from: "1.0.0",
  to: "2.0.0",
  title: "Sessions need SESSION_SECRET in production",
  docs: "upgrading.md#tightened-defaults-and-conventions",
  async detect(app) {
    if (!app.hasGoFiles()) return [];
    const files = await app.goFacts([...SESSION_NAMES, ...BOOT_NAMES]);
    if (files === null) return [];
    const found: Finding[] = [];
    let where: { file: string; line: number; what: string } | null = null;
    for (const file of files) {
      if (file.test) continue;
      const use = file.uses.find((u) => SESSION_NAMES.includes(u.name));
      const module = file.imports.find((i) => SESSION_MODULES.test(i.path));
      if (use) where ??= { file: file.file, line: use.line, what: `${file.alias}.${use.name}` };
      else if (module) where ??= { file: file.file, line: module.line, what: `package ${SESSION_MODULES.exec(module.path)![1]}` };
    }
    // what the generated file says, when the app was built by 2.0 already
    const marked = /UsesSessions\("([^":]+):(\d+): ([^"]+)"\)/.exec(app.read("api/borgo.gen.go") ?? "");
    if (marked) where ??= { file: marked[1]!, line: Number(marked[2]), what: marked[3]! };
    if (!where) return [];
    const named = app
      .files((name) => /^\.env(\.production)?$/.test(name) || /(^|\/)((docker-)?compose[^/]*\.ya?ml|fly\.toml|[^/]+\.service)$/.test(name))
      .some((file) => (app.read(file) ?? "").includes("SESSION_SECRET"));
    if (!named) {
      found.push({
        file: where.file,
        line: where.line,
        manual: true,
        confirm: true,
        message: `this app uses sessions (${where.what}) and no .env, .env.production, compose file, fly.toml or unit names SESSION_SECRET: set it to 32 random bytes or more wherever the app is deployed (openssl rand -base64 48), or the boot refuses`,
      });
    }
    for (const file of files) {
      if (!file.test) continue;
      const boot = file.uses.find((u) => BOOT_NAMES.includes(u.name));
      if (!boot || /Setenv\(\s*"SESSION_SECRET"/.test(app.read(file.file) ?? "")) continue;
      found.push({
        file: file.file,
        line: boot.line,
        manual: true,
        message: `this test calls ${file.alias}.${boot.name} on an app that uses sessions: add t.Setenv("SESSION_SECRET", "...32 bytes or more...") before it`,
      });
    }
    return found;
  },
};

export default step;
