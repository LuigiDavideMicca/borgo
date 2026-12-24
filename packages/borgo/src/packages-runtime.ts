// What the render service takes of packages.ts at boot: the tags of the head,
// the additions to the policy, the settings to refuse a boot for, and the
// entries added to sitemap.ts, feeds.ts and llms.ts. Computed once: nothing
// here is called per request, and nothing is handed a request.
import type { Csp } from "./csp";
import { defineEnv, envMetaOf, type EnvMeta } from "./env";
import type { Feeds } from "./feeds";
import type { Llms, LlmsSection } from "./llms";
import { recordSurface, surfaceText } from "./packages-lock";
import { headTagHtml, readPackagesValue, packagesCsp, resolveHead, type PackageHeadTag, type PackageListContext, type PackageRecord } from "./packages";
import type { Sitemap, SitemapEntry } from "./sitemap";
import { appName, createdFeeds, createdLlms, createdSitemap, packageFeedPath } from "./packages-conventions";

export type PackagesRuntime = {
  // what the boot says: a convention the packages would make and cannot, for want of an origin
  notes: string[];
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
  notes: [],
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
  if (!Array.isArray(got)) throw new Error(`package ${pkg.name}: ${field} returns a list [BORGO_E9008]`);
  return got as T[];
};

// an address a package adds: one of the app's own, never another site's
// - and one of the package's own: at its mount or under it. The entries are
// computed while the app runs, so they are in no file the app accepted; what
// was accepted is the mount, and a package cannot put another address - a
// page of the app's, a page that does not exist - into the app's sitemap,
// feeds or llms.txt
const ownPath = (pkg: PackageRecord, field: string, path: unknown): string => {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[\s<>"\\]/.test(path)) {
    throw new Error(`package ${pkg.name}: ${field} names ${JSON.stringify(path)}, and a package adds addresses of the app alone: a path, "/docs/start" [BORGO_E9008]`);
  }
  const mount = pkg.pages?.mount;
  const plain = path.split(/[?#]/)[0]!;
  if (mount === undefined || plain.split("/").includes("..") || !(mount === "/" || plain === mount || plain.startsWith(`${mount}/`))) {
    throw new Error(
      `package ${pkg.name}: ${field} names ${JSON.stringify(path)}, ${mount === undefined ? "and the package mounts no pages" : `outside its mount ${mount}`}: a package adds the addresses of its own pages to the app's ${field}, and no others [BORGO_E9008]`,
    );
  }
  return path;
};

export function packagesRuntime(
  value: unknown,
  { dev, origin = null, canCreate = Boolean(origin), checked }: { dev: boolean; origin?: string | null; canCreate?: boolean; checked?: Record<string, string> },
): PackagesRuntime {
  if (value === undefined || value === null) return NONE;
  // read as data and checked again, field by field: the list this process
  // imported is not the object the build checked
  const list = readPackagesValue(value);
  if (!list) {
    throw new Error(`packages.ts must export default definePackages([...]) from "borgo-framework" [BORGO_E9001]`);
  }
  // and held to what the build checked and the app accepted: the mount, the
  // policy, the tags of the head, the settings, the commands. A record that
  // is another one at boot - a package that answers differently the second
  // time it is asked - does not start
  // No list of what the build checked is a refusal, not a pass: the first
  // server read it off the wrong value, got undefined, and served every
  // record unchecked
  if (!checked || typeof checked !== "object") {
    throw new Error(
      `packages.ts lists ${list.length === 1 ? "a package" : "packages"} (${list.map((pkg) => pkg.name).join(", ") || "none"}) and the build's manifest does not say what it checked of ${list.length === 1 ? "it" : "them"}: ` +
        `nothing is served from a record no build was held to. Build again with this borgo (\`borgo build\`) [BORGO_E9017]`,
    );
  }
  // each package's tags, asked for once: the array compared with the build's
  // is the array written into the document. Asked twice, a head that answers
  // by turns passed the comparison and wrote something else
  const tagsOf = new Map(list.map((pkg) => [pkg.name, resolveHead(pkg, { dev })]));
  {
    const names = list.map((pkg) => pkg.name);
    const differs = [...new Set([...names, ...Object.keys(checked)])].find((name) => {
      const pkg = list.find((one) => one.name === name);
      return !pkg || checked[name] !== surfaceText(recordSurface(pkg, dev, tagsOf.get(pkg.name)!));
    });
    if (differs !== undefined) {
      throw new Error(
        `package ${differs} is not, at boot, what the build checked: what it declares - its mount, its additions to the policy, its head tags, its settings or its commands - changed between \`borgo build\` and this start. ` +
          `Nothing is served from a record nobody accepted: build again, and read what \`borgo packages accept\` would write [BORGO_E9017]`,
      );
    }
  }
  if (!list.length) return NONE;
  const head = list.map((pkg) => ({ package: pkg.name, tags: tagsOf.get(pkg.name)! })).filter((h) => h.tags.length);
  const ctx: PackageListContext = { dev, origin };
  const withSitemap = list.filter((pkg) => pkg.sitemap);
  const withFeeds = list.filter((pkg) => pkg.feeds);
  const withLlms = list.filter((pkg) => pkg.llms);
  // a file of a convention the app has not written is made of the packages'
  // entries when the app has an origin to write its addresses under; without
  // one nothing is served, and the boot says what to set
  const notes: string[] = [];
  const made = <T>(file: "sitemap" | "feeds" | "llms", from: readonly PackageRecord[], make: () => T): T | null => {
    if (canCreate) return make();
    notes.push(`${from.map((pkg) => pkg.name).join(", ")} ${from.length === 1 ? "adds" : "add"} to ${file}.ts, which the app does not have, and no origin is known to write addresses under: nothing is served for it until BORGO_ORIGIN is set where the app runs, or the app writes ${file}.ts`);
    return null;
  };
  return {
    notes,
    names: list.map((pkg) => pkg.name),
    head,
    headHtml:
      head.map((h) => h.tags.map((tag) => headTagHtml(tag, h.package)).join("")).join("") +
      // borgo dev alone: the script that lists the packages' panels (packages-build.ts)
      (dev && list.some((pkg) => pkg.dev?.panels?.length) ? '<script type="module" src="/__borgo/dev/panels.js" data-borgo-dev></script>' : ""),
    csp: packagesCsp(list),
    envMetas: list.map((pkg) => settingsMeta(pkg)).filter((meta): meta is EnvMeta => meta !== null),
    sitemap(given) {
      if (!withSitemap.length) return given;
      // an app with no sitemap.ts: the packages' entries make one (packages-conventions.ts)
      const own = given ?? made("sitemap", withSitemap, createdSitemap);
      if (!own) return given;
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
    feeds(given) {
      if (!withFeeds.length) return given;
      if (!given) {
        // an app with no feeds.ts: each package's items are a feed of its own
        if (!made("feeds", withFeeds, createdFeeds)) return given;
        return {
          feeds: withFeeds.map((pkg) => ({
            path: packageFeedPath(pkg.name),
            title: `${appName()}: ${pkg.name}`,
            items: async () =>
              (await listed<{ title: string; path: string; date: string | Date; summary?: string }>(pkg, "feeds", ctx)).map((item) => ({
                title: String(item?.title),
                url: ownPath(pkg, "feeds", item?.path),
                date: item.date,
                ...(typeof item.summary === "string" ? { summary: item.summary } : {}),
              })),
          })),
        };
      }
      const own = given;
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
    llms(given) {
      if (!withLlms.length) return given;
      const own = given ?? made("llms", withLlms, createdLlms);
      if (!own) return given;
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
