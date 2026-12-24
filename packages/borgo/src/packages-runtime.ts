// What the render service takes of packages.ts at boot: the tags of the head,
// the additions to the policy, the settings to refuse a boot for, and the
// entries added to sitemap.ts, feeds.ts and llms.ts. Computed once: nothing
// here is called per request, and nothing is handed a request.
import type { Csp } from "./csp";
import { defineEnv, envMetaOf, type EnvMeta } from "./env";
import type { Feeds } from "./feeds";
import type { Llms, LlmsSection } from "./llms";
import { headTagHtml, isPackages, packagesCsp, resolveHead, unacceptedCsp, cspLiteral, type PackageHeadTag, type PackageListContext, type PackageRecord } from "./packages";
import type { Sitemap, SitemapEntry } from "./sitemap";

export type PackagesRuntime = {
  names: string[];
  // every package's tags, in list order, as the shell's head carries them
  headHtml: string;
  head: Array<{ package: string; tags: PackageHeadTag[] }>;
  csp: Csp;
  envMetas: EnvMeta[];
  sitemap: (own: Sitemap | undefined) => Sitemap | undefined;
  feeds: (own: Feeds | undefined) => Feeds | undefined;
  llms: (own: Llms | undefined) => Llms | undefined;
};

const NONE: PackagesRuntime = {
  names: [],
  headHtml: "",
  head: [],
  csp: {},
  envMetas: [],
  sitemap: (own) => own,
  feeds: (own) => own,
  llms: (own) => own,
};

// a package's settings as env.ts's own schemas are read: the same refusals at boot
export function settingsMeta(pkg: PackageRecord, env: Record<string, string | undefined> = process.env): EnvMeta | null {
  if (!pkg.settings || !Object.keys(pkg.settings).length) return null;
  return envMetaOf(defineEnv({ server: pkg.settings }, env));
}

const listed = async <T>(pkg: PackageRecord, field: "sitemap" | "feeds" | "llms", ctx: PackageListContext): Promise<T[]> => {
  const run = pkg[field] as ((ctx: PackageListContext) => unknown) | undefined;
  if (!run) return [];
  const got = await run(ctx);
  if (!Array.isArray(got)) throw new Error(`package ${pkg.name}: ${field} returns a list [BORGO_E8008]`);
  return got as T[];
};

// an address a package adds: one of the app's own, never another site's
const ownPath = (pkg: PackageRecord, field: string, path: unknown): string => {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[\s<>"\\]/.test(path)) {
    throw new Error(`package ${pkg.name}: ${field} names ${JSON.stringify(path)}, and a package adds addresses of the app alone: a path, "/docs/start" [BORGO_E8008]`);
  }
  return path;
};

export function packagesRuntime(value: unknown, { dev, origin = null }: { dev: boolean; origin?: string | null }): PackagesRuntime {
  if (value === undefined || value === null) return NONE;
  if (!isPackages(value)) {
    throw new Error(`packages.ts must export default definePackages([...]) from "borgo-framework" [BORGO_E8001]`);
  }
  const list = value as readonly PackageRecord[];
  if (!list.length) return NONE;
  for (const pkg of list) {
    // the build refused this already: a boot from an edited packages.ts is told the same
    const missing = unacceptedCsp(pkg);
    if (Object.keys(missing).length) {
      throw new Error(`package ${pkg.name} adds to the content security policy and packages.ts does not accept it: write accept(${pkg.name}(...), { csp: ${cspLiteral(pkg.csp!)} }) [BORGO_E8012]`);
    }
  }
  const head = list.map((pkg) => ({ package: pkg.name, tags: resolveHead(pkg, { dev }) })).filter((h) => h.tags.length);
  const ctx: PackageListContext = { dev, origin };
  const withSitemap = list.filter((pkg) => pkg.sitemap);
  const withFeeds = list.filter((pkg) => pkg.feeds);
  const withLlms = list.filter((pkg) => pkg.llms);
  return {
    names: list.map((pkg) => pkg.name),
    head,
    headHtml:
      head.map((h) => h.tags.map((tag) => headTagHtml(tag, h.package)).join("")).join("") +
      // borgo dev alone: the script that lists the packages' panels (packages-build.ts)
      (dev && list.some((pkg) => pkg.dev?.panels?.length) ? '<script type="module" src="/assets/borgo-panels.js" data-borgo-dev></script>' : ""),
    csp: packagesCsp(list),
    envMetas: list.map((pkg) => settingsMeta(pkg)).filter((meta): meta is EnvMeta => meta !== null),
    sitemap(own) {
      if (!own || !withSitemap.length) return own;
      return {
        ...own,
        entries: async (context) => {
          const mine = own.entries ? await own.entries(context) : [];
          const added: SitemapEntry[] = [];
          for (const pkg of withSitemap) {
            for (const entry of await listed<{ path: string; lastModified?: string | Date }>(pkg, "sitemap", ctx)) {
              added.push({ path: ownPath(pkg, "sitemap", entry?.path), ...(entry.lastModified !== undefined ? { lastModified: entry.lastModified } : {}) });
            }
          }
          return [...mine, ...added];
        },
      };
    },
    feeds(own) {
      if (!own || !withFeeds.length) return own;
      return {
        ...own,
        feeds: own.feeds.map((feed) => ({
          ...feed,
          items: async (context) => {
            const mine = await feed.items(context);
            const added = [];
            for (const pkg of withFeeds) {
              for (const item of await listed<{ feed: string; title: string; path: string; date: string | Date; summary?: string }>(pkg, "feeds", ctx)) {
                if (item?.feed !== feed.path) continue;
                added.push({ title: String(item.title), url: ownPath(pkg, "feeds", item.path), date: item.date, ...(typeof item.summary === "string" ? { summary: item.summary } : {}) });
              }
            }
            return [...mine, ...added];
          },
        })),
      };
    },
    llms(own) {
      if (!own || !withLlms.length) return own;
      return {
        ...own,
        sections: async (context) => {
          const mine = typeof own.sections === "function" ? await own.sections(context) : own.sections;
          const added: LlmsSection[] = [];
          for (const pkg of withLlms) {
            const links = (await listed<{ title: string; path: string; description?: string }>(pkg, "llms", ctx)).map((link) => ({
              title: String(link?.title),
              url: ownPath(pkg, "llms", link?.path),
              ...(typeof link.description === "string" ? { description: link.description } : {}),
            }));
            if (links.length) added.push({ title: pkg.name, links });
          }
          return [...mine, ...added];
        },
      };
    },
  };
}
