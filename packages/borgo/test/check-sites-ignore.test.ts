import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fragmentId, ignoreRefusal, ignoredPath, pageFacts, parseCheckArgv, readSites, runCheck, type CheckReport, type Finding } from "../src/check";

// What the first sites checked with `borgo check` could not say to it: that
// /_u/ is the reverse proxy's, that a link names a section that is not
// there, and which of the six sites of one process it should read.

const page = (body: string, head = "") =>
  new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${head}</head><body>${body}</body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
const seo = (origin: string, path: string) =>
  `<link rel="canonical" href="${origin}${path}"><meta property="og:title" content="t"><meta property="og:image" content="${origin}/og.png?page=${encodeURIComponent(path)}&amp;v=2">`;

// one process, two sites told apart by Host, and a counter only a proxy would answer
const SITES = { family: "family.example", react: "react.example" } as const;
const asked: { host: string; path: string }[] = [];
let server: ReturnType<typeof Bun.serve>;
let target = "";

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "");
      asked.push({ host, path: url.pathname + url.search });
      const site = host === SITES.react ? "react" : host === SITES.family || host === "127.0.0.1" ? "family" : null;
      if (!site) return new Response("no site answers under this name", { status: 421 });
      const origin = `https://${SITES[site]}`;
      const counter = `<script defer src="/_u/script.js" data-website-id="x"></script>`;
      switch (url.pathname) {
        case "/sitemap.xml":
          return new Response(
            `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${(site === "react" ? ["/", "/hooks"] : ["/", "/guide"]).map((p) => `<url><loc>${origin}${p}</loc></url>`).join("")}</urlset>`,
            { headers: { "content-type": "application/xml" } },
          );
        case "/":
          return page(
            site === "react"
              ? `<h1 id="react">React</h1><a href="/hooks#use-state">hooks</a> <a href="https://${SITES.family}/guide">the family</a>${counter}`
              : `<h1 id="family">Family</h1><a href="#family">here</a> <a href="#nowhere">gone</a> <a href="#">top</a> <a href="#top">top</a> <a href="#:~:text=Family">text</a>` +
                  `<a href="/guide#install">install</a> <a href="/guide#caf%C3%A9">coffee</a> <a href="/guide#old-name">named</a> <a href="/guide#removed">removed</a> <a href="/guide?tab=2#removed">removed again</a>` +
                  `<a href="/file.pdf#page=2">a file</a> <img src="/_u/pixel.gif">${counter}`,
            seo(origin, "/"),
          );
        case "/guide":
          return site === "family" ? page(`<h2 id="install">Install</h2><h2 id="café">Coffee</h2><a name="old-name"></a><a href="/#family">home</a>`, seo(origin, "/guide")) : new Response("not found", { status: 404 });
        case "/hooks":
          return site === "react" ? page(`<h2 id="use-state">useState</h2>`, seo(origin, "/hooks")) : new Response("not found", { status: 404 });
        case "/og.png":
          return url.searchParams.get("v") === "2" ? new Response("png", { headers: { "content-type": "image/png" } }) : new Response("no v", { status: 400 });
        case "/file.pdf":
          return new Response("pdf", { headers: { "content-type": "application/pdf" } });
        default:
          return new Response("not found", { status: 404 });
      }
    },
  });
  target = `http://127.0.0.1:${server.port}`;
});

afterAll(() => server.stop(true));

const base = { maxPages: 50, browser: "off" as const, widths: [360], strict: false };
const kinds = (report: CheckReport, kind: string) => report.findings.filter((f: Finding) => f.kind === kind);

test("an address the proxy answers is broken to the crawl, and not once it is told so", async () => {
  const before = await runCheck({ ...base, target });
  expect(kinds(before, "broken").map((f) => f.url).sort()).toEqual(["/_u/pixel.gif", "/_u/script.js"]);
  asked.length = 0;
  const lines: string[] = [];
  const after = await runCheck({ ...base, target, ignore: ["/_u/"], log: (line) => lines.push(line) });
  expect(kinds(after, "broken")).toEqual([]);
  expect(after.errors).toBe(0);
  // not asked for at all: the app is not the one that answers there
  expect(asked.filter((a) => a.path.startsWith("/_u"))).toEqual([]);
  expect(lines).toContain("2 addresses not asked for (--ignore)");
  // one address, and not what is beside it
  const one = await runCheck({ ...base, target, ignore: ["/_u/script.js"] });
  expect(kinds(one, "broken").map((f) => f.url)).toEqual(["/_u/pixel.gif"]);
});

test("--ignore takes a path or the start of one, and never the whole site", () => {
  expect(ignoredPath("/_u/script.js", ["/_u/"])).toBe(true);
  expect(ignoredPath("/_u", ["/_u/"])).toBe(true);
  expect(ignoredPath("/_upload", ["/_u/"])).toBe(false);
  expect(ignoredPath("/_u/script.js", ["/_u/script.js"])).toBe(true);
  expect(ignoredPath("/_u/script.json", ["/_u/script.js"])).toBe(false);
  expect(ignoredPath("/about", [])).toBe(false);
  for (const bad of ["/", "_u/", "//cdn.example/x", "/a?b", "/a#b", "/a b", "/a/*", "https://x.example/"]) expect(ignoreRefusal(bad)).not.toBeNull();
  expect(ignoreRefusal("/_u/")).toBeNull();
});

test("a link's #fragment is an id of the page it leads to, on the same page and on another", async () => {
  const report = await runCheck({ ...base, target, ignore: ["/_u/"] });
  const found = kinds(report, "fragment");
  expect(found.map((f) => `${f.url} ${f.detail}`).sort()).toEqual([
    "/ the link #nowhere names #nowhere, and this page has no element with that id",
    "/ the link /guide#removed names #removed, and /guide has no element with that id",
    // another address of the same document, and so said once more
    "/ the link /guide?tab=2#removed names #removed, and /guide?tab=2 has no element with that id",
  ]);
  expect(found.every((f) => f.severity === "warning")).toBe(true);
  // an id, an encoded id, an <a name>, #top, an empty one and a text directive raised nothing; nor did a file
  expect(report.errors).toBe(0);
});

test("--fragments makes a link to a missing section an error, or leaves it unread; a warning without it", async () => {
  const count = async (fragments?: "error" | "warn" | "off") => {
    const report = await runCheck({ ...base, target, ignore: ["/_u/"], ...(fragments ? { fragments } : {}) });
    return { severities: [...new Set(kinds(report, "fragment").map((f) => f.severity))], errors: report.errors, warnings: report.warnings };
  };
  expect(await count()).toEqual({ severities: ["warning"], errors: 0, warnings: 3 });
  expect(await count("warn")).toEqual(await count());
  expect(await count("error")).toEqual({ severities: ["error"], errors: 3, warnings: 0 });
  expect(await count("off")).toEqual({ severities: [], errors: 0, warnings: 0 });
  expect(parseCheckArgv([])).toMatchObject({ ok: true, fragments: "warn" });
  expect(parseCheckArgv(["--fragments=error"])).toMatchObject({ ok: true, fragments: "error" });
  expect(parseCheckArgv(["--fragments", "off"])).toMatchObject({ ok: true, fragments: "off" });
  for (const bad of [["--fragments"], ["--fragments=strict"], ["--fragments", "warning"]]) expect(parseCheckArgv(bad).ok).toBe(false);
  // through the command: exit 1 with error, 0 with off, and 0 with warn unless --strict
  const app = mkdtempSync(join(tmpdir(), "borgo-check-fragments-"));
  try {
    const code = async (...args: string[]) => (await run(app, target, "--no-browser", "--ignore", "/_u/", ...args)).exitCode;
    expect(await code()).toBe(0);
    expect(await code("--strict")).toBe(1);
    expect(await code("--fragments=error")).toBe(1);
    expect(await code("--fragments=off", "--strict")).toBe(0);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}, 60_000);

test("what a fragment names: decoded, and nothing for the ones every page has", () => {
  expect(fragmentId("#install")).toBe("install");
  expect(fragmentId("#caf%C3%A9")).toBe("café");
  expect(fragmentId("#a%zz")).toBe("a%zz");
  expect(fragmentId("#section:~:text=x")).toBe("section");
  for (const none of ["#", "", "#top", "#TOP", "#:~:text=x"]) expect(fragmentId(none)).toBeNull();
});

test("a page's ids are read by the parser, with the names of its anchors", async () => {
  const facts = await pageFacts(`<html><body><h2 id="a&amp;b">x</h2><a name="old"></a><!-- <p id="commented"> --><script>var s = '<p id="in-script">';</script><p id="">empty</p></body></html>`);
  expect([...facts.ids].sort()).toEqual(["a&b", "old"]);
});

// React writes & as &amp; in every attribute: the canonical link, the
// alternates and the card's address are attributes too
test("the canonical, the alternates and og:image are read as the browser reads them, &amp; as &", async () => {
  const facts = await pageFacts(
    `<html><head><link rel="canonical" href="https://site.example/search?q=a&amp;page=2">` +
      `<link rel="alternate" hreflang="it" href="https://site.example/it/cerca?q=a&amp;page=2">` +
      `<meta property="og:image" content="https://site.example/og.png?t=a&amp;v=2"><meta property="og:url" content="/x?a=1&#38;b=2"></head><body></body></html>`,
  );
  expect(facts.canonical).toBe("https://site.example/search?q=a&page=2");
  expect(facts.hreflang).toEqual([{ lang: "it", href: "https://site.example/it/cerca?q=a&page=2" }]);
  expect(facts.og["og:image"]).toBe("https://site.example/og.png?t=a&v=2");
  expect(facts.og["og:url"]).toBe("/x?a=1&b=2");
  // and the crawl asks for the card at that address: /og.png answers 400 without v=2
  const report = await runCheck({ ...base, target, ignore: ["/_u/"] });
  expect(kinds(report, "broken")).toEqual([]);
});

test("one site of a process that serves several is asked for by its name", async () => {
  asked.length = 0;
  const react = await runCheck({ ...base, target, host: SITES.react, site: "react", ignore: ["/_u/"] });
  expect(react.site).toBe("react");
  expect(react.host).toBe(SITES.react);
  expect(react.pages.sort()).toEqual(["/", "/hooks"]);
  // the family's pages are another site's: its link is not followed, and nothing was asked under another name
  expect(new Set(asked.map((a) => a.host))).toEqual(new Set([SITES.react]));
  expect(react.findings).toEqual([]);
  // without a name the same address is the default site's, as before
  const family = await runCheck({ ...base, target, ignore: ["/_u/"] });
  expect(family.pages.sort()).toEqual(["/", "/guide", "/guide?tab=2"]);
  expect(family.site).toBeUndefined();
});

test("the arguments: --ignore, --site, --host and --all-sites; one way to name a site at a time", () => {
  expect(parseCheckArgv([])).toMatchObject({ ok: true, ignore: [], allSites: false });
  expect(parseCheckArgv(["--ignore", "/_u/", "--ignore=/stats/,/px.gif"])).toMatchObject({ ok: true, ignore: ["/_u/", "/stats/", "/px.gif"] });
  expect(parseCheckArgv(["--site", "react"])).toMatchObject({ ok: true, site: "react" });
  expect(parseCheckArgv(["--host=React.Example.com"])).toMatchObject({ ok: true, host: "react.example.com" });
  expect(parseCheckArgv(["--all-sites"])).toMatchObject({ ok: true, allSites: true });
  for (const bad of [["--ignore"], ["--ignore", "/"], ["--ignore", "_u"], ["--site"], ["--site", "React"], ["--host", "https://react.example.com"], ["--host", "react.example.com:3000"], ["--host", "a/b"], ["--site", "react", "--all-sites"], ["--host", "a.example", "--site", "a"]]) {
    expect(parseCheckArgv(bad).ok).toBe(false);
  }
});

const cli = join(import.meta.dir, "..", "src", "cli.ts");
const run = async (cwd: string, ...args: string[]) => {
  const child = Bun.spawn([process.execPath, cli, "check", ...args], { cwd, env: { ...process.env, NO_COLOR: "1" }, stdout: "pipe", stderr: "pipe" });
  const stdout = await new Response(child.stdout).text();
  return { exitCode: await child.exited, stdout };
};

test("--site and --all-sites read the sites the build wrote, and say so where there are none", async () => {
  const app = mkdtempSync(join(tmpdir(), "borgo-check-sites-"));
  try {
    expect(readSites(app)).toBeNull();
    expect((await run(app, target, "--no-browser", "--site", "react")).exitCode).toBe(2);
    mkdirSync(join(app, ".borgo"));
    writeFileSync(
      join(app, ".borgo", "site.json"),
      JSON.stringify({ sites: { default: "family", list: [{ id: "family", origin: `https://${SITES.family}`, hosts: [SITES.family] }, { id: "react", origin: `https://${SITES.react}`, hosts: [SITES.react] }] } }),
    );
    expect(readSites(app)).toEqual({ default: "family", list: [{ id: "family", origin: `https://${SITES.family}`, host: SITES.family }, { id: "react", origin: `https://${SITES.react}`, host: SITES.react }] });

    const one = await run(app, target, "--no-browser", "--json", "--ignore", "/_u/", "--site", "react");
    expect(one.exitCode).toBe(0);
    expect(JSON.parse(one.stdout)).toMatchObject({ target, site: "react", host: SITES.react, pages: expect.arrayContaining(["/hooks"]), errors: 0 });

    const all = await run(app, target, "--no-browser", "--json", "--ignore", "/_u/", "--all-sites");
    expect(all.exitCode).toBe(0);
    const whole = JSON.parse(all.stdout) as { target: string; sites: CheckReport[]; errors: number; warnings: number };
    expect(whole.sites.map((s) => s.site)).toEqual(["family", "react"]);
    expect(whole.errors).toBe(0);
    // the family's two links to sections that are not there, counted in the total
    expect(whole.warnings).toBe(whole.sites[0]!.warnings + whole.sites[1]!.warnings);
    expect(whole.sites[0]!.findings.some((f) => f.kind === "fragment")).toBe(true);
    // a warning fails under --strict, whichever site it is on
    expect((await run(app, target, "--no-browser", "--ignore", "/_u/", "--all-sites", "--strict")).exitCode).toBe(1);
    // without --ignore the counter is an error on both
    const broken = await run(app, target, "--no-browser", "--all-sites");
    expect(broken.exitCode).toBe(1);
    expect(broken.stdout).toContain("2 sites, ");

    expect((await run(app, target, "--no-browser", "--site", "vue")).exitCode).toBe(2);
    // a name no site answers under is refused by the front: the check could not run
    const unknown = await run(app, target, "--no-browser", "--host", "nobody.example");
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stdout).toContain("answers no site under the name nobody.example");
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
  expect(existsSync(app)).toBe(false);
}, 60_000);
