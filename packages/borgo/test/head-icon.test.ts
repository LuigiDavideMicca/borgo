import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeHeadLink, shownRelOf, shownRels, withoutShellLinks } from "../src/router";
import { headHtml } from "../src/util";

// docs/sites.md said the favicon of each site belongs in the page's head,
// read from site.data, and head.links dropped every rel="icon": an app with
// sites.ts had one icon for all its sites, or a script that swapped it.

test("a head may name the site's icon, its home-screen icon and its manifest, as paths of the site", () => {
  expect(
    headHtml({
      links: [
        { rel: "icon", href: "/favicon-vue.svg", type: "image/svg+xml" },
        { rel: "icon", href: "/favicon-vue-32.png", sizes: "32x32", type: "image/png" },
        { rel: "apple-touch-icon", href: "/apple-vue.png" },
        { rel: "Manifest", href: "/vue.webmanifest" },
      ],
    }),
  ).toBe(
    '<link rel="icon" href="/favicon-vue.svg" type="image/svg+xml" data-borgo-head>' +
      '<link rel="icon" href="/favicon-vue-32.png" type="image/png" sizes="32x32" data-borgo-head>' +
      '<link rel="apple-touch-icon" href="/apple-vue.png" data-borgo-head>' +
      '<link rel="manifest" href="/vue.webmanifest" data-borgo-head>',
  );
});

test("an icon of another origin, or of no address, is not written", () => {
  for (const href of ["https://elsewhere.example/i.png", "http://elsewhere.example/i.png", "//elsewhere.example/i.png", "data:image/svg+xml,<svg/>", "javascript:alert(1)", "i.png", "/a b.png", ""]) {
    for (const rel of ["icon", "apple-touch-icon", "manifest"]) expect(safeHeadLink({ rel, href })).toBeNull();
  }
});

test("only what says what the file is travels with it: no crossorigin, no as, no handler", () => {
  expect(safeHeadLink({ rel: "icon", href: "/i.svg", type: "image/svg+xml", sizes: "any", media: "(prefers-color-scheme: dark)", crossorigin: "use-credentials", as: "script", onload: "x()", integrity: "sha256-x", imagesrcset: "https://elsewhere.example/a 2x" })).toEqual([
    ["rel", "icon"],
    ["href", "/i.svg"],
    ["type", "image/svg+xml"],
    ["sizes", "any"],
    ["media", "(prefers-color-scheme: dark)"],
  ]);
  // what still loads and runs or styles stays out
  for (const rel of ["stylesheet", "preload", "modulepreload", "prefetch", "dns-prefetch", "preconnect", "icon stylesheet", "mask-icon"]) {
    expect(safeHeadLink({ rel, href: "/x" })).toBeNull();
  }
});

test("the links of index.html with the same rel step aside, and no other", () => {
  const shell = [
    "<head>",
    '    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />',
    "    <link rel='shortcut icon' href='/favicon.ico'>",
    '    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
    '    <link rel="manifest" href="/manifest.webmanifest" />',
    '    <link rel="stylesheet" href="/assets/style.css" />',
    '    <link href="/feed.xml" rel=alternate type="application/rss+xml">',
    "",
  ].join("\n");
  const head = { links: [{ rel: "icon", href: "/favicon-vue.svg" }, { rel: "manifest", href: "https://elsewhere.example/m.json" }] };
  // the manifest of another origin is not written, so the shell's stays
  expect([...shownRels(head)]).toEqual(["icon"]);
  expect(withoutShellLinks(shell, shownRels(head))).toBe(
    [
      "<head>",
      '    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
      '    <link rel="manifest" href="/manifest.webmanifest" />',
      '    <link rel="stylesheet" href="/assets/style.css" />',
      '    <link href="/feed.xml" rel=alternate type="application/rss+xml">',
      "",
    ].join("\n"),
  );
  expect(withoutShellLinks(shell, shownRels({ links: [{ rel: "canonical", href: "/x" }] }))).toBe(shell);
  expect(withoutShellLinks(shell, new Set(["icon", "apple-touch-icon", "manifest"]))).not.toContain("icon");
  expect(shownRelOf("Shortcut  ICON")).toBe("icon");
  expect(shownRelOf("stylesheet")).toBeNull();
});

// applyHead is inside mount()'s closure: the browser half is held to the
// same two functions by its source
test("the browser runtime takes the shell's links out by the same rule, and puts them back", () => {
  const runtime = readFileSync(join(import.meta.dir, "../src/mount.ts"), "utf8");
  const apply = runtime.slice(runtime.indexOf("function applyHead"), runtime.indexOf("// props prefetched on hover"));
  // (what it writes them with is tab.ts, one for both kinds of page)
  const tab = readFileSync(join(import.meta.dir, "../src/tab.ts"), "utf8");
  const writes = tab.slice(tab.indexOf("export function writeHead"), tab.indexOf("export const langOf"));
  expect(apply).toContain("safeHeadLink(link)");
  expect(apply).toContain("writeHead(");
  expect(writes).toContain('shown.add(shownRelOf(el.getAttribute("rel")))');
  expect(writes).toContain('link[rel]:not([data-borgo-head])');
  expect(writes).toContain("document.head.appendChild(el)");
});
