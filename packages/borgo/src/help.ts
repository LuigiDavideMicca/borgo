// `borgo help`, `borgo --help`, `borgo --version` and `borgo <command> --help`: what each command does, in one line,
// and how it is written. Read from here alone: nothing of an app is looked at, and nothing is started
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { banner, c } from "./colors";

type Command = { does: string; usage: string; more?: [string, string][]; docs: string };
const ENGINE: [string, string] = ["--intarsio", "draw the pages with borgo's own engine"];
const JSON_: [string, string] = ["--json", "one JSON object on stdout, for a program"];

// in the order somebody meets them
export const COMMANDS: Record<string, Command> = {
  dev: { does: "run the app, rebuild at each save and refresh the open pages", usage: "borgo dev [--intarsio]", more: [ENGINE], docs: "dev-experience.md" },
  build: { does: "build for production into dist/ and public/assets/", usage: "borgo build [--json] [--sourcemap] [--intarsio]", more: [JSON_, ["--sourcemap", "keep the source maps of the browser's files, in dist/"], ENGINE], docs: "deploy.md" },
  start: { does: "serve what borgo build made", usage: "borgo start [--front|--render]", more: [["--front", "the Go front alone, beside a render service in another container"], ["--render", "that render service"]], docs: "deploy.md" },
  reload: { does: "have the running borgo start take a new build of the pages, with no restart", usage: "borgo reload", docs: "deploy.md" },
  export: { does: "write the pages as files into dist/site/, for a host of files", usage: "borgo export [--language <tag>] [--intarsio]", more: [["--language <tag>", "the one language to write, in an app whose addresses name none"], ENGINE], docs: "deploy.md" },
  mirror: { does: "serve, from here, the app of the server BORGO_MIRROR_OF names", usage: "borgo mirror", docs: "mirror.md" },
  doctor: { does: "check this machine and this app: versions, ports, generated types", usage: "borgo doctor [--json]", more: [JSON_], docs: "dev-experience.md" },
  routes: { does: "list every page and api route: how it is served, what guards it, what it ships", usage: "borgo routes [--json]", more: [JSON_], docs: "dev-experience.md" },
  check: { does: "read the app that is running as a crawler and a phone do: broken links, metadata, width", usage: "borgo check [<address>] [--json] ...", docs: "dev-experience.md" },
  audit: { does: "look for the security mistakes borgo knows by name", usage: "borgo audit [--json] [--deps] ...", docs: "security.md" },
  openapi: { does: "write the api as an OpenAPI document, or compare two (openapi diff)", usage: "borgo openapi [--out <file>]", docs: "typed-bridge.md" },
  migrate: { does: "the database's migrations: which are applied, apply them, check them, back up", usage: "borgo migrate <status|up|check|backup>", docs: "migrate.md" },
  upgrade: { does: "bring the app to the installed borgo: the plan, then --write", usage: "borgo upgrade [--write] [--check] [--json] [--to <version>] [--confirm <step>]", more: [["--write", "make the edits; without it, only the plan"], ["--check", "exit 1 while something is left to do"], JSON_, ["--to <version>", "the version of the Go module to name"], ["--confirm <step>", "say that a step left to you is done"]], docs: "dev-experience.md" },
  docs: { does: "where the docs of this version are on disk, and the headings that match", usage: "borgo docs [words of a heading]", docs: "README.md" },
  deploy: { does: "write a deployment's files (init), or send the app to a server (push)", usage: "borgo deploy init <caddy|nginx|systemd|socket|tls|compose|split|fly|cloudrun> [--force]\n         borgo deploy push <host> [--dry-run]", docs: "deploy.md" },
  packages: { does: "what the packages of packages.ts add to the app, and accept what changed", usage: "borgo packages [accept]", docs: "packages.md" },
  compiler: { does: "measure which components React Compiler would pay for", usage: "borgo compiler [--write]", more: [["--write", "write them into react-compiler.json"]], docs: "react-compiler.md" },
  i18n: { does: "compare the messages of every language: what is missing, what nobody uses", usage: "borgo i18n check", docs: "i18n.md" },
  font: { does: "download a font into the app, once, and declare it in fonts.ts", usage: "borgo font <add|search|list> ...", docs: "fonts.md" },
  pwa: { does: "write what makes the app installable: manifest, icons, service worker", usage: "borgo pwa init [--force]", docs: "pwa.md" },
  indexnow: { does: "tell search engines which addresses changed", usage: "borgo indexnow [--all] [--dry-run] [--endpoint <address>]", docs: "sitemaps-and-feeds.md" },
  mcp: { does: "the app's dev session for a coding agent, over the Model Context Protocol", usage: "borgo mcp [--allow-remote-check]", docs: "dev-experience.md" },
};

// these say more of themselves than there is room for here
const OWN = new Set(["audit", "check", "font", "indexnow", "mcp", "openapi"]);

const version = () => (JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")) as { version: string }).version;

export function helpText(): string {
  const wide = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
  return [
    `\n  ${banner()}\n`,
    `  usage: borgo <${Object.keys(COMMANDS).join("|")}>\n`,
    ...Object.entries(COMMANDS).map(([name, { does }]) => `    ${name.padEnd(wide)}  ${c.dim(does)}`),
    `\n  borgo <command> --help says how one is written. The docs: borgo docs\n`,
  ].join("\n");
}

/** What `borgo <argv>` prints when help is what was asked; null when it was not. */
export function helpAsked(argv: readonly string[]): string | null {
  const [command = "--help", ...rest] = argv;
  if (/^(-v|--version)$/.test(command)) return version();
  if (/^(-h|--help|help)$/.test(command)) {
    const one = COMMANDS[rest[0] ?? ""];
    return one && Object.hasOwn(COMMANDS, rest[0]!) ? commandHelp(rest[0]!, one) : helpText();
  }
  if (!Object.hasOwn(COMMANDS, command) || OWN.has(command)) return null;
  return rest.some((arg) => arg === "-h" || arg === "--help") ? commandHelp(command, COMMANDS[command]!) : null;
}

function commandHelp(name: string, { does, usage, more = [], docs }: Command): string {
  const wide = Math.max(0, ...more.map(([flag]) => flag.length));
  return [`\n  ${banner(name)}\n`, `  ${does}\n`, `  usage: ${usage}`, ...(more.length ? [""] : []), ...more.map(([flag, what]) => `    ${flag.padEnd(wide)}  ${c.dim(what)}`), `\n  ${c.dim(`node_modules/borgo-framework/docs/${docs}`)}\n`].join("\n");
}
