// The TypeScript half of borgo's example package: a record, and nothing that
// runs because the package is installed. An app lists it in packages.ts -
//
//   import { accept, definePackages } from "borgo-framework";
//   import analytics from "borgo-example-analytics";
//
//   export default definePackages([
//     accept(analytics({ mount: "/analytics", script: "https://stats.example.com/s.js" }), {
//       csp: { "script-src": ["https://stats.example.com"], "connect-src": ["https://stats.example.com"] },
//     }),
//   ]);
//
// - and mounts its Go half in main.go:
//
//   analytics.Mount(borgo.Under("/api/analytics"), analytics.Options{DB: db, Queue: queue})
import { definePackage, type PackageRecord } from "borgo-framework";

export type AnalyticsOptions = {
  // where the page of the collected views is mounted; "/analytics" when absent
  mount?: string;
  // a hosted script to load on every page, by its https address. Its origin is
  // added to the policy, which the app accepts in packages.ts
  script?: string;
  // "own": the package's page outside the app's layout, behind the app's guards all the same
  layout?: "own" | "app";
};

export default function analytics(options: AnalyticsOptions = {}): PackageRecord {
  const mount = options.mount ?? "/analytics";
  const origin = options.script ? new URL(options.script).origin : null;
  return definePackage({
    name: "analytics",
    version: "0.1.0",
    // 1.7.0 is what borgo's own tree says until the commit that releases 2.0
    borgo: "^2.0.0 || ~1.7.0",
    pages: { dir: new URL("./pages", import.meta.url), mount, layout: options.layout ?? "app" },
    settings: {
      // the name the views are reported under
      ANALYTICS_SITE: { type: "string", default: "example" },
      // days a view is kept before `borgo analytics prune` removes it
      ANALYTICS_KEEP_DAYS: { type: "number", default: 90 },
    },
    ...(origin ? { csp: { "script-src": [origin], "connect-src": [origin] } } : {}),
    head: () => [
      { tag: "meta", name: "analytics:collect", content: "/api/analytics/collect" },
      ...(options.script ? [{ tag: "script" as const, src: options.script, defer: true, data: { site: "example" } }] : []),
    ],
    // one rule for its own page, after whatever the app's stylesheet is
    style: (css) => `${css}\n.analytics-views td{padding:.25rem .75rem;font-variant-numeric:tabular-nums}\n`,
    // Markdown of the package's own, compiled by the app's content pipeline
    content: { "analytics-notes": { dir: new URL("./content/notes", import.meta.url) } },
    sitemap: () => [],
    llms: () => [{ title: "Page views", path: mount, description: "The views this site has collected, by page." }],
    types: () => ({ "analytics.d.ts": "declare module \"borgo-example-analytics/stat\" {\n  export type Stat = { path: string; views: number };\n}\n" }),
    admin: [{ label: "Analytics", href: mount, role: "admin" }],
    dev: { panels: [{ id: "analytics", title: "Views", entry: new URL("./panel.ts", import.meta.url) }] },
    commands: {
      // `borgo analytics where`: said without the app running
      where: () => {
        console.log(`analytics: the views are at ${mount}, collected by POST /api/analytics/collect`);
        return 0;
      },
    },
    agents: new URL("./AGENTS.md", import.meta.url),
  });
}
