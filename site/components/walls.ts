import type { Building } from "@/components/Scene";
import { doc } from "@/lib/site";

// The eight places of "inside the walls". Everything borgo has is in one of
// them: a few names at once, the rest under "more". What a place shows as its
// example is content/snippets/<id>.md, but for the API's, which the page draws.
export type Place = { id: Building; title: string; say: string; first: Array<[name: string, href: string]>; more: Array<[name: string, href: string]> };

export const PLACES: Place[] = [
  {
    id: "pages",
    title: "Pages",
    say: "A file is an address. Its components run on the server, and from one page to the next only what changed is sent.",
    first: [
      ["Server components", doc("client-navigation", "server-pages-borgo_engine2")],
      ["Live pieces among them", doc("client-navigation", "use-client-in-a-server-page")],
      ["Kept components, live parts", doc("kept-components")],
    ],
    more: [
      ["From page to page by data", doc("client-navigation", "going-between-server-pages-without-a-document-borgo_navigation1")],
      ["Islands in Svelte, Vue and Solid", doc("adapter-islands")],
      ["Layouts and streaming", doc("pages-and-routing", "layouts")],
      ["Layouts with several holes", doc("pages-and-routing", "slots-a-layout-with-more-than-one-hole")],
      ["Form actions", doc("pages-and-routing", "form-actions")],
      ["Kept and shared pages (ISR)", doc("pages-and-routing", "cached-pages")],
      ["Catch-all routes and redirects", doc("pages-and-routing", "catch-all-routes")],
      ["Several languages", doc("i18n")],
      ["Light, dark and your own themes", doc("theme")],
      ["Content in Markdown", doc("content")],
      ["Typed links", doc("pages-and-routing", "links-to-pages")],
      ["Structured data", doc("pages-and-routing", "structured-data")],
      ["Sitemap, robots.txt, feeds, llms.txt", doc("sitemaps-and-feeds")],
      ["Pages that hydrate whole", doc("pages-and-routing", "streaming-ssr")],
      ["Hydrated when seen", doc("client-navigation", "partial-hydration")],
      ["Islands, pieces on their own", doc("client-navigation", "islands")],
      ["No JavaScript at all", doc("pages-and-routing", "hydration-control")],
      ["Scripts that are not React", doc("client-entries")],
      ["React Compiler", doc("react-compiler")],
      ["Every module of a folder", doc("recipe-import-glob")],
      ["An app on the desktop and the phone", doc("pwa")],
    ],
  },
  {
    id: "api",
    title: "APIs",
    say: "You write the handler in Go. borgo reads it and writes the TypeScript, so the two halves cannot disagree.",
    first: [
      ["How the bridge reads your Go", doc("typed-bridge")],
      ["Routes in TypeScript", doc("typed-bridge", "routes-in-typescript")],
      ["Errors with a type", doc("typed-bridge", "typed-errors-what-a-route-refuses-with")],
    ],
    more: [
      ["Rules written once", doc("typed-bridge", "rules-written-once-check-tags")],
      ["An OpenAPI document", doc("typed-bridge", "an-openapi-document-borgo-openapi")],
      ["A typed environment", doc("environment")],
      ["Rate limits", doc("security", "rate-limiting-a-route-borgolimit")],
      ["The visitor's country", doc("middleware-and-authorization", "the-visitors-country")],
      ["Tests for handlers, loaders and actions", doc("testing")],
    ],
  },
  {
    id: "data",
    title: "Data",
    say: "Postgres or SQLite, through the driver you already use. Migrations are SQL files, applied in order.",
    first: [
      ["Changes that show at once", doc("mutations")],
      ["The database", doc("database")],
      ["Migrations", doc("migrate")],
    ],
    more: [
      ["Many customers from one app", doc("tenancy")],
      ["Cached until the data changes", doc("pages-and-routing", "cached-pages")],
      ["Asked once per request", doc("pages-and-routing", "asking-once-per-request")],
    ],
  },
  {
    id: "access",
    title: "Sign-in and permissions",
    say: "Sessions, passwords and company accounts are here. Who may do what is one function, and it is yours.",
    first: [
      ["Permissions", doc("permissions")],
      ["Sessions and sign-in", doc("auth-and-sessions")],
      ["Passkeys", doc("passkey")],
    ],
    more: [
      ["Codes from an authenticator app", doc("totp")],
      ["Password reset", doc("account")],
      ["OpenID Connect", doc("auth-and-sessions", "signing-in-through-a-provider-borgooidc")],
      ["SAML, for a company account", doc("auth-and-sessions", "signing-in-through-a-saml-provider-borgosaml")],
      ["LDAP, for a directory", doc("auth-and-sessions", "signing-in-against-a-directory-borgoldap")],
      ["Middleware, in both halves", doc("middleware-and-authorization")],
      ["CSRF protection", doc("security", "csrf-protection")],
      ["A nonced CSP by default", doc("security", "content-security-policy")],
      ["borgo audit", doc("security", "borgo-audit")],
    ],
  },
  {
    id: "realtime",
    title: "Realtime",
    say: "Event streams and WebSockets come from the same Go process. Who was away for a moment gets what they missed.",
    first: [
      ["After a lost connection", doc("realtime", "a-topic-that-can-be-resumed")],
      ["Typed WebSockets", doc("realtime", "typed-events")],
      ["Server-sent events", doc("realtime", "server-sent-events")],
    ],
    more: [
      ["Fewer writes on a busy topic", doc("realtime", "a-busy-topic")],
      ["One socket for a page", doc("realtime", "one-socket-for-a-page")],
      ["Across several instances", doc("more-than-one-instance")],
    ],
  },
  {
    id: "jobs",
    title: "Background jobs",
    say: "Work that waits, repeats or fails and tries again. The queue is a table in your own database.",
    first: [
      ["The queue", doc("jobs")],
      ["A job that waits for others", doc("jobs", "a-job-that-waits-for-others")],
      ["Mail", doc("mail")],
    ],
    more: [
      ["On a schedule", doc("cron")],
      ["Written with the change that causes it", doc("jobs", "enqueue-with-the-change-that-causes-it")],
    ],
  },
  {
    id: "files",
    title: "Files and images",
    say: "Pictures are made in every size when you build. Uploads go to a folder or to an S3 bucket.",
    first: [
      ["Images", doc("images")],
      ["Uploads and buckets", doc("storage")],
      ["Fonts from your own server", doc("fonts")],
    ],
    more: [
      ["Social cards", doc("social-cards")],
      ["Pictures without sharp", doc("images", "the-encoder")],
      ["Pictures resized on request", doc("images", "a-picture-named-at-run-time")],
    ],
  },
  {
    id: "online",
    title: "Going online",
    say: "A server of yours and one command over ssh. If the new version is wrong, the one before comes back.",
    first: [
      ["borgo deploy push", doc("deploy", "borgo-deploy-push")],
      ["A new build without a restart", doc("deploy", "a-new-build-without-a-restart")],
      ["Docker, Caddy, nginx, systemd", doc("deploy", "borgo-deploy-init")],
    ],
    more: [
      ["HTTPS and HTTP/2", doc("deploy", "tls-and-http2-at-the-front")],
      ["Packages", doc("packages")],
      ["Static export", doc("deploy", "static-export")],
      ["Health, readiness, metrics", doc("deploy", "health-and-metrics")],
      ["Web Vitals from real visitors", doc("deploy", "web-vitals-from-real-visitors")],
      ["More than one core for the pages", doc("deploy", "more-than-one-core-for-the-pages")],
      ["Switched off when idle", doc("deploy", "switched-off-when-idle-fly-cloud-run")],
      ["A second instance", doc("more-than-one-instance")],
      ["Behind a CDN", doc("cdn")],
      ["A mirror near the visitors", doc("mirror")],
      ["Several sites from one process", doc("sites")],
      ["The whole site, checked", doc("testing", "the-whole-site-borgo-check")],
      ["Coming from Next.js", doc("porting-from-nextjs")],
    ],
  },
];
