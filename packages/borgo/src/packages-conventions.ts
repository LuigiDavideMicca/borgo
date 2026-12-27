// What a package's entries make when the app has no file of the convention
// yet: a package that lists addresses for the sitemap, items for a feed or
// links for llms.txt is served even in an app with no sitemap.ts, feeds.ts
// or llms.ts. The file made holds the packages' entries alone - an app's own
// pages are listed when the app writes the file and says so - and the build
// prints that it is made.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Feeds } from "./feeds";
import type { Llms } from "./llms";
import type { Sitemap } from "./sitemap";

export const CONVENTIONS = ["sitemap", "feeds", "llms"] as const;
export type Convention = (typeof CONVENTIONS)[number];

// a string a package chose, as a terminal may be shown it: no escape
// sequence, no control character, no line break, no character that reorders
// or hides the text around it, and not longer than a line can carry
export function terminalSafe(text: unknown, max = 200): string {
  const clean = String(text)
    // CSI, OSC and the two-byte escapes, whole
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-Z\\-_]/g, "")
    // by what Unicode says of a character, as packages.ts refuses them
    // (UNSEEN): a control, a line break of any kind and a space that is not
    // the space become a space; a format character and whatever is shown as
    // nothing are taken out
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]|(?! )\p{Zs}/gu, " ")
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu, "");
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

// the name an app goes by where it has said none: its package.json's
export function appName(appDir = process.cwd()): string {
  try {
    const name = (JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")) as { name?: unknown }).name;
    if (typeof name === "string" && name.trim()) return terminalSafe(name.trim().replace(/^@[^/]+\//, ""), 80);
  } catch {}
  return "site";
}

// the address of the feed a package's items are served at in an app without feeds.ts
export const packageFeedPath = (name: string) => `/feeds/${name}.xml`;

export const createdSitemap = (): Sitemap => ({ routes: false });
export const createdLlms = (appDir = process.cwd()): Llms => ({ title: appName(appDir), sections: [] });
export const createdFeeds = (): Feeds => ({ feeds: [] });

// which conventions the packages make in this app, for the build to print:
// under the last package of the block, once
export function createdConventionLines(packages: ReadonlyArray<{ name: string; sitemap?: boolean; feeds?: boolean; llms?: boolean }>, appDir = process.cwd()): string[] {
  const lines: string[] = [];
  const adding = (key: Convention) => packages.filter((pkg) => pkg[key]).map((pkg) => terminalSafe(pkg.name, 60));
  const said = (names: string[]) => `${names.length === 1 ? "package" : "packages"} ${names.join(", ")}`;
  if (adding("sitemap").length && !existsSync(join(appDir, "sitemap.ts"))) {
    lines.push(`/sitemap.xml is made by ${said(adding("sitemap"))}: the app has no sitemap.ts, so it lists their entries alone - write sitemap.ts to list the app's pages too`);
  }
  if (adding("feeds").length && !existsSync(join(appDir, "feeds.ts"))) {
    lines.push(`${adding("feeds").map(packageFeedPath).join(", ")} ${adding("feeds").length === 1 ? "is" : "are"} made by ${said(adding("feeds"))}: the app has no feeds.ts, so each package's items are a feed of its own`);
  }
  if (adding("llms").length && !existsSync(join(appDir, "llms.ts"))) {
    lines.push(`/llms.txt is made by ${said(adding("llms"))}: the app has no llms.ts, so it is titled ${JSON.stringify(appName(appDir))} and holds their sections alone`);
  }
  return lines.length ? ["  ~ made by packages - served where the app has an origin to write addresses under (BORGO_ORIGIN, i18n.ts or sites.ts):", ...lines.map((line) => `      ${line}`)] : [];
}
