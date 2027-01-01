import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

// e2e/contact.e2e.ts listens here as the mail server; set before the workers
// start, so they read the port the server was given
process.env.BORGO_E2E_SMTP_PORT ??= "3925";
// the example's two ports, for a machine where 3400 or 3901 is taken: set
// either before `playwright test` and every spec reads it from here, the specs
// that name a port of their own (the api's listener, a raw fetch) included
process.env.BORGO_E2E_PORT ??= "3400";
process.env.BORGO_E2E_API_PORT ??= "3901";
const appURL = `http://localhost:${process.env.BORGO_E2E_PORT}`;

// the "app" project runs against a production build of examples/tasks; the
// "dev" project (fast refresh) starts its own dev server from the spec and
// runs after, so the two builds never race over public/assets
const config = defineConfig({
  testDir: "e2e",
  // .e2e.ts, not .spec.ts: `bun test` with no arguments collects *.spec.ts
  // anywhere under the repo, so these files used to load under bun's runner and
  // die 17 times on "Playwright Test did not expect test() to be called here" -
  // a red that meant "wrong command", indistinguishable from a real one. Bun's
  // discovery patterns are *.test.*, *_test.*, *.spec.* and *_spec.*, so this
  // extension is out of its reach while staying in Playwright's. e2e/reach.test.ts
  // keeps a stray .spec.ts from quietly putting them back.
  testMatch: "**/*.e2e.ts",
  // a correct app on a machine that is doing other things too: what is waited
  // for is waited for longer than a stall lasts, and the test longer than that
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "line" : "list",
  projects: [
    // a server already listening on the port is reused outside CI, and what
    // it is was never asked: another checkout's build, or another app, ran the
    // whole suite and failed it in a hundred unrelated ways. This asks first
    {
      name: "served-app",
      testMatch: /served-app\.setup\.ts$/,
      use: { baseURL: appURL },
    },
    {
      name: "app",
      dependencies: ["served-app"],
      testIgnore: /fastrefresh|adapter-islands|react-compiler|ssr-string|boundaries-|navigation-(?:client|served|router|over|forms|adapters|first-island)|export|clear-all|isr|borgo-check|i18n-never|i18n-detect|sites|tenants|site-template|template-forms|client-polish|(?:pwa|theme|overlay|routes|react-on-demand|i18n-as-needed|packages|authz-doors|permissions|server-pages|realtime-resume|mutation|two-builds|borgo-reload|borgo-reload-navigation|dev-frames|dev-inspector|dev-tailwind|dev-monorepo|dev-moves|dev-life|intarsio-dev)\.e2e\.ts$/,
      use: { baseURL: appURL },
    },
    // an app of its own, built from e2e/fixtures/i18n-never and served on
    // ports of its own: nothing it does touches the example's server
    {
      name: "i18n-never",
      testMatch: /i18n-never.e2e.ts$/,
    },
    // e2e/fixtures/theme: a theme that follows the hour, axes and
    // borgo.SetTheme, on a server of its own
    {
      name: "theme",
      testMatch: /theme\.e2e\.ts$/,
    },
    // borgo's own page renderer against react-dom/server in a browser: every
    // case of packages/borgo/test/ssr-string/corpus.tsx, its DOM and what
    // development React says while hydrating it. A server of its own, on a
    // port the system picks
    {
      name: "renderer",
      testMatch: /ssr-string-hydrate\.e2e\.ts$/,
    },
    // a server page's "use client" boundaries against one React tree: every page of
    // packages/borgo/test/boundaries-tree/pages.ts as plain React has it and as borgo has it, and what each logs.
    // A server of its own, on a port the system picks
    {
      name: "boundaries",
      testMatch: /boundaries-[a-z]+\.e2e\.ts$/,
    },
    // the browser half of navigation by data: every case of the renderer's corpus and of the format as an answer drawn
    // in the page, beside its document. A server of its own, on a port the system picks
    {
      name: "navigation-client",
      testMatch: /navigation-client\.e2e\.ts$/,
    },
    // the same from end to end: an app built and served, whose every page is asked for as a document and as an answer
    {
      name: "navigation-served",
      testMatch: /navigation-served\.e2e\.ts$/,
    },
    // ...and from page to page, by its links: an app of both kinds of page, built and served
    {
      name: "navigation-router",
      testMatch: /navigation-(?:router|over|forms)\.e2e\.ts$/,
    },
    // e2e/fixtures/server-pages, built and served with BORGO_ENGINE=2: pages
    // that are never hydrated rendered as server components, their islands
    // with an id scope each. Two servers of its own, from the one build
    {
      name: "server-pages",
      testMatch: /server-pages\.e2e\.ts$/,
    },
    // sites.ts: three sites from one process, e2e/fixtures/sites, on ports
    // of its own. The browser reaches their names through this rule, which
    // sends every *.test name to loopback and nothing else anywhere
    {
      name: "sites",
      testMatch: /sites\.e2e\.ts$/,
      use: { launchOptions: { args: ["--host-resolver-rules=MAP *.test 127.0.0.1"] } },
    },
    // e2e/fixtures/tenants: one app and its customers, on three servers of its
    // own. *.localhost is loopback to every browser, with no rule
    {
      name: "tenants",
      testMatch: /tenants\.e2e\.ts$/,
    },
    // i18n.ts's detect and the port of a next.js site: e2e/fixtures/i18n-detect
    {
      name: "i18n-detect",
      testMatch: /i18n-detect\.e2e\.ts$/,
    },
    // e2e/fixtures/client-polish, an app of its own: jsonLd, href, view
    // transitions and BORGO_VITALS, on a server of its own with the vitals on
    {
      name: "client-polish",
      testMatch: /client-polish.e2e.ts$/,
    },
    // e2e/fixtures/routes, an app of its own: 2.0's route groups, guards,
    // slots and intercepted pages in a browser
    {
      name: "routes",
      testMatch: /routes\.e2e\.ts$/,
    },
    // e2e/fixtures/realtime-resume, an app of its own: a kept topic and a reader
    // key, in a browser whose connection the spec cuts and mends
    {
      name: "realtime-resume",
      testMatch: /realtime-resume\.e2e\.ts$/,
    },
    // e2e/fixtures/two-builds, built twice and started on a port of its own
    {
      name: "two-builds",
      testMatch: /two-builds\.e2e\.ts$/,
    },
    // e2e/fixtures/adapter-islands, an app of its own: islands of svelte, vue and
    // solid under both renderers, exported and in borgo dev; and between pages that
    // are navigated by data
    {
      name: "adapter-islands",
      testMatch: /(?:adapter-islands|navigation-adapters|navigation-first-island|react-on-demand)\.e2e\.ts$/,
    },
    // e2e/fixtures/react-compiler, an app of its own: with its react-compiler.json
    // and without it, under both renderers, and in borgo dev
    {
      name: "react-compiler",
      testMatch: /react-compiler\.e2e\.ts$/,
    },
    // the same fixture as adapter-islands with pages of its own: a tab over a borgo reload
    {
      name: "borgo-reload",
      testMatch: /borgo-reload(?:-navigation)?\.e2e\.ts$/,
    },
    // e2e/fixtures/mutation, an app of its own: useMutation against a server that
    // answers when the spec says so
    {
      name: "mutation",
      testMatch: /mutation\.e2e\.ts$/,
    },
    // e2e/fixtures/packages, an app of its own: the example package of
    // examples/analytics listed in packages.ts and mounted in main.go
    {
      name: "packages",
      testMatch: /packages\.e2e\.ts$/,
    },
    // e2e/fixtures/authz-doors and packages/borgo/test/fixtures/doors-app.ts,
    // an app of its own: every door of a closed page, through the go front
    {
      name: "authz-doors",
      testMatch: /authz-doors\.e2e\.ts$/,
    },
    // packages/borgo/test/fixtures/permission-app.ts, an app of its own: what a
    // browser keeps of a permission after a sign-out
    {
      name: "permissions",
      testMatch: /permissions\.e2e\.ts$/,
    },
    // e2e/fixtures/i18n-as-needed, an app of its own: the default language
    // without a prefix, through the go front
    {
      name: "i18n-as-needed",
      testMatch: /i18n-as-needed\.e2e\.ts$/,
    },
    // e2e/fixtures/pwa, an app with a pwa.ts, on a server of its own: the
    // manifest and the head as the browser reads them, on a desk and on a phone
    {
      name: "pwa",
      testMatch: /pwa\.e2e\.ts$/,
    },
    // clear-all wipes the shared task list, so it waits for the parallel
    // app specs instead of racing their fixtures
    {
      name: "clear-all",
      testMatch: /clear-all/,
      dependencies: ["app"],
      use: { baseURL: appURL },
    },
    // isr asserts cache hits by render stamp, and any parallel spec that
    // writes a task drops the news page mid-assert, so it runs alone
    {
      name: "isr",
      testMatch: /isr/,
      dependencies: ["clear-all"],
      use: { baseURL: appURL },
    },
    // borgo check on the example: after the specs that write tasks and the
    // one that reads render stamps, which its crawl would both disturb
    {
      name: "check",
      testMatch: /borgo-check/,
      dependencies: ["isr"],
      use: { baseURL: appURL },
    },
    {
      name: "dev",
      testMatch: /fastrefresh/,
      dependencies: ["check"],
      use: { baseURL: "http://localhost:3410" },
    },
    // borgo dev's error overlay, on e2e/fixtures/overlay: a dev server of its
    // own on free ports, once under borgo's policy and once under a nonce's
    {
      name: "overlay",
      testMatch: /overlay\.e2e\.ts$/,
    },
    // borgo dev with a page open: what a save of a layout, an island or an error
    // page does to it (e2e/fixtures/dev-frames), and the inspector of the dev
    // tools' bar. Dev servers of their own, on free ports
    {
      name: "dev-tools",
      testMatch: /dev-(?:frames|inspector|tailwind|monorepo|moves|life)\.e2e\.ts$/,
    },
    // borgo dev --intarsio: e2e/fixtures/intarsio-dev, and the apps of other
    // specs drawn once by Intarsio and once by react-dom. Dev servers of their
    // own, on free ports
    {
      name: "intarsio-dev",
      testMatch: /intarsio-dev\.e2e\.ts$/,
    },
    // the site template of create-borgo, scaffolded, built and started on
    // ports of its own: nothing of the example's server is involved, so it
    // runs beside the app specs
    {
      name: "site-template",
      testMatch: /site-template|template-forms/,
      // both files pack packages/borgo, which writes its docs/ anew: never at once
      workers: 1,
    },
    // export rebuilds the example's production assets and adds scratch pages,
    // so it runs last, alone, against its own static server
    {
      name: "export",
      testMatch: /export/,
      dependencies: ["dev"],
    },
  ],
  // BORGO_E2E_NO_APP=1: for a run of the projects that start a server of their
  // own and never ask the example's (the renderer project in the react-release
  // job of ci.yml), the example is neither built nor started. A run that names only such projects needs no telling (below)
  webServer: process.env.BORGO_E2E_NO_APP === "1" ? undefined : {
    command: "bun run build && bun run start",
    cwd: "examples/tasks",
    url: appURL,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      ...process.env,
      // explicit rather than left to `borgo start`'s re-exec default, so the
      // production build under test is served without an extra supervisor hop
      NODE_ENV: "production",
      // loopback only: nothing outside this machine is meant to reach a
      // server under test, and on Windows it spares a firewall prompt
      BORGO_HOST: "127.0.0.1",
      PORT: process.env.BORGO_E2E_PORT,
      API_PORT: process.env.BORGO_E2E_API_PORT,
      DB_PATH: "e2e-prod.db",
      BORGO_METRICS: "1",
      // env.e2e.ts greps the built assets for this value: a server variable
      // must never reach a client bundle
      ENV_SENTINEL: "borgo-env-server-sentinel-7f3a",
      // deliberately NOT the schema's default: a client value that matches
      // the default cannot tell "the define shipped it" from "the browser
      // fell back", which is exactly the survival a mutation run found
      BORGO_PUBLIC_APP_NAME: "tasks-e2e",
      // e2e/country.e2e.ts: the header a CDN in front writes, and a database
      // of documentation and loopback ranges written by country_test.go
      BORGO_COUNTRY_HEADER: "CF-IPCountry",
      BORGO_GEOIP_DB: fileURLToPath(new URL("./testdata/geoip/borgo-test-country.mmdb", import.meta.url)),
      // e2e/contact.e2e.ts: the contact form queues its letters on the Postgres
      // BORGO_E2E_DATABASE_URL names - CI has one, and the spec fails there
      // without it - and sends them through the spec's fake mail server. Under its
      // own name: the specs that boot servers of their own pass process.env on
      ...(process.env.BORGO_E2E_DATABASE_URL ? { DATABASE_URL: process.env.BORGO_E2E_DATABASE_URL } : {}),
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: process.env.BORGO_E2E_SMTP_PORT,
      CONTACT_FROM: "site@example.com",
      CONTACT_TO: "owner@example.com",
    },
  },
});

// The projects a run names with --project, and whether one of them asks the example, itself or by one it waits for. A
// name this file does not know - a pattern - may be anything
const named = process.argv.flatMap((arg, i, all) => (arg === "--project" ? [all[i + 1] ?? ""] : arg.startsWith("--project=") ? [arg.slice(10)] : []));
const asksExample = (name: string): boolean => {
  const project = config.projects!.find((one) => one.name === name);
  return !project || project.use?.baseURL === appURL || !!project.dependencies?.some(asksExample);
};
if (named.length && !named.some(asksExample)) config.webServer = undefined;

export default config;
