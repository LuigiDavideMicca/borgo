// A page shown over another runs the rules of both, each as its own document does:
// where a rule also depends on the language of the address, on the site or on the
// tenant, nothing is shown over a page whose document refuses: the page asked for is opened.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { request } from "node:http";
import { join } from "node:path";
import { readNavigation } from "../src/navigation-build";
import { builtApp, servable, type Served } from "./built-app";

setDefaultTimeout(60_000);

const SERVER = "export const hydrate = false;\n";
const index = `<!DOCTYPE html><html lang="en"><head><title>places</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`;
const main = (name: string) => `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "${name}/api"\n)\n\nfunc main() { borgo.Serve() }\n`;
// `closed`: whether the folder /<area> of this place is for whoever has the cookie; `place`: what a loader is told of where it is
const pages = (under: string, closed: string, place: string): Record<string, string> => ({
  // the area is read once, in the layout every page has, and handed down
  [`pages/${under}_layout.tsx`]: `export const guard = async ({ request, once }: any) => ({ area: await once("area", () => new URL(request.url).pathname.match(/(vault|doc|sheet)/)?.[1]) });\nexport default ({ children }: any) => <div>{children}</div>;\n`,
  [`pages/${under}login.tsx`]: `${SERVER}export default () => <main>login</main>;\n`,
  // and judged by one that reads nothing else of the address
  [`pages/${under}vault/_layout.tsx`]: `import { redirect } from "borgo-framework";
export const loader = (c: any) => (c.guarded.area === "vault" && ${closed} && !(c.request.headers.get("cookie") ?? "").includes("who=ada") ? redirect("/login") : {});
export default ({ children, modal }: any) => <section>{children}{modal}</section>;
`,
  [`pages/${under}vault/(@modal)/default.tsx`]: "export default () => null;\n",
  [`pages/${under}vault/index.tsx`]: `export default () => <main>vault</main>;\n`,
  [`pages/${under}vault/server.tsx`]: `${SERVER}export default () => <main>vault</main>;\n`,
  ...Object.fromEntries(["doc", "sheet"].flatMap((name) => [
    [`pages/${under}${name}/[id].tsx`, `${name === "sheet" ? SERVER : ""}export const loader = () => ({ word: "the page" });\nexport default ({ word }: any) => <main>{word}</main>;\n`],
    [`pages/${under}vault/(@modal)/(..)${name}/[id].tsx`, `export const loader = (c: any) => ({ word: ["over", ${place}, c.guarded.area, c.params.id].join("-") });\nexport default ({ word }: any) => <dialog open>{word}</dialog>;\n`],
  ])),
});
const api = `package api\n\nimport (\n\t"net/http"\n\n\t"github.com/LuigiDavideMicca/borgo/v2"\n)\n\n//borgo:route GET /api/x\nfunc x(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, true) }\n`;

type Place = { host: string; prefix: string; closed: boolean; word: string };
const apps = {
  "a language and a site": {
    app: builtApp("left-sites", {
      "index.html": index,
      "main.go": main("leftsites"),
      "api/api.go": api,
      "i18n.ts": `import { defineI18n } from "borgo-framework";\nexport const i18n = defineI18n({ languages: ["en", "it"], defaultLanguage: "en", localePrefix: "always" });\n`,
      "sites.ts": `import { defineSites } from "borgo-framework";\nexport const sites = defineSites({ default: "one", sites: { one: { origin: "https://one.test", data: {} }, two: { origin: "https://two.test", data: {} } } });\n`,
      // (closed in Italian, on the second site alone)
      ...pages("[lang]/", `c.lang === "it" && c.site.id === "two"`, `c.lang, c.site.id`),
    }, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" }),
    warm: "/en/login",
    places: ["one", "two"].flatMap((site) => ["en", "it"].map((lang): Place => ({ host: `${site}.test`, prefix: `/${lang}`, closed: site === "two" && lang === "it", word: `${lang}-${site}` }))),
  },
  "a tenant": {
    app: builtApp("left-tenant", {
      "index.html": index,
      "main.go": main("lefttenant"),
      "api/api.go": api.replace('import (\n', 'import (\n\t"context"\n') + `
type Brand struct { Name string \`json:"name"\` }
type Keys struct{}

//borgo:tenant
func TenantByHost(ctx context.Context, host string) (borgo.Tenant[Brand, Keys], error) { return byID(host[:len(host)-len(".localhost")]) }

//borgo:tenant-by-id
func TenantByID(ctx context.Context, id string) (borgo.Tenant[Brand, Keys], error) { return byID(id) }

func byID(id string) (borgo.Tenant[Brand, Keys], error) {
	if id != "acme" && id != "globex" {
		return borgo.Tenant[Brand, Keys]{}, borgo.ErrNoTenant
	}
	return borgo.Tenant[Brand, Keys]{ID: id, Public: Brand{Name: id}}, nil
}
`,
      ...pages("", `c.tenant.id === "acme"`, "c.tenant.id"),
    }, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" }),
    warm: "/readyz",
    places: ["acme", "globex"].map((id): Place => ({ host: `${id}.localhost`, prefix: "", closed: id === "acme", word: id })),
  },
};

for (const [what, { app, warm, places }] of Object.entries(apps)) {
  describe.skipIf(!servable)(`a rule of the page being left that depends on ${what}`, () => {
    let at: Served;
    beforeAll(async () => {
      await app.make();
      at = await app.serve({}, warm);
    }, 300_000);
    afterAll(() => app.clean(), 60_000);

    const ask = (host: string, path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; to: string; text: string }>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port: at.port, path, headers: { Host: host, ...headers }, timeout: 20_000 }, (res) => {
          let text = "";
          res.setEncoding("utf8").on("data", (more: string) => (text += more));
          res.on("end", () => resolve({ status: res.statusCode!, to: String(res.headers.location ?? ""), text }));
        });
        req.on("timeout", () => req.destroy(new Error("no answer")));
        req.on("error", reject);
        req.end();
      });

    for (const { host, prefix, closed, word } of places) {
      test(`${host}${prefix}: ${closed ? "closed to a stranger" : "open"}, by the document and by both doors`, async () => {
        const build = /__BORGO_NAV__=\["([0-9a-f]{16})"/.exec((await ask(host, `${prefix}/vault/server`, { Cookie: "who=ada" })).text)?.[1] ?? readNavigation(join(app.dir, ".borgo"))!.build;
        for (const cookie of ["", "who=ada"]) {
          const who: Record<string, string> = cookie ? { Cookie: cookie } : {};
          const shut = closed && !cookie;
          for (const left of ["/vault", "/vault/server", "/%76ault", "/vault/"]) {
            const from = encodeURIComponent(prefix + left);
            if (left.startsWith("/v") && !left.endsWith("/")) expect({ left, status: (await ask(host, prefix + left, who)).status }).toEqual({ left, status: shut ? 303 : 200 });
            const props = await ask(host, `${prefix}/doc/7?__borgo=props&__borgo_from=${from}`, who);
            const nav = await ask(host, `${prefix}/sheet/7?__borgo=nav&__borgo_build=${build}&__borgo_from=${from}`, { "X-Borgo-Nav": "1", ...who });
            for (const [door, { text }, over] of [["props", props, `over-${word}-doc-7`], ["nav", nav, `over-${word}-sheet-7`]] as const) {
              expect({ door, left, cookie, over: /over-[\w-]+/.exec(text)?.[0] ?? null, own: text.includes("the page"), sent: text.includes("/login") }).toEqual({ door, left, cookie, over: shut ? null : over, own: shut, sent: false });
            }
          }
        }
      });
    }
  });
}
