// What a fill is given and what it sends its api, against what is in its key.
// Whatever of a request changes the one changes the other: for every header
// there is, a copy drawn for a request without it is never given to one with
// it, unless a fill of that one's own would have come out the same.
import { afterAll, describe, expect, test } from "bun:test";
import * as React from "react";
import { i18nRuntime } from "../src/i18n-server";
import { LANGUAGE_HEADER } from "../src/i18n";
import { defineI18n } from "../src/index";
import { registerCsrf } from "../src/internal";
import { keep, type KeepPer, type KeepSlot } from "../src/keep";
import { keepServer, type KeepWiring } from "../src/keep-server";
import { permissionSlot } from "../src/permission-scope";
import { SITE_HEADER } from "../src/sites";
import { TENANT_HEADER, tenantMemory } from "../src/tenants-server";
import { lookFromCookie } from "../src/theme";
import { collect, engine } from "./ssr-string/engine";

const slot = (globalThis as Record<symbol, unknown>)[Symbol.for("borgo.keep")] as KeepSlot;
slot.host = null;
registerCsrf(React as never);
const scopeBefore = permissionSlot().current;
// says every header it was sent
const api = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => Response.json([...req.headers].filter(([name]) => !/^(host|connection|accept-encoding|user-agent|accept)$/.test(name)).sort(), { headers: { "X-Borgo-Read": "-" } }) });
const base = `http://127.0.0.1:${api.port}`;
afterAll(() => {
  api.stop(true);
  permissionSlot().current = scopeBefore;
});

const PER: KeepPer[][] = [[], ["visitor"], ["language"], ["theme"], ["visitor", "language", "theme"]];
const All = PER.map((per) => keep(`facts.${per.join("-") || "none"}`, { revalidate: 60, per }, async (_: object, ctx) => {
  const { api: call, once, t, ...given } = Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(ctx)).map(([name, own]) => [name, "value" in own ? own.value : "refused"])) as any;
  // a name of the request's, and not a fact of it: a new one each time, for what the key says
  const sent = JSON.stringify(await call("GET /api/x")).replaceAll(/n\d\b/g, "a name");
  return <p>{sent} {JSON.stringify(given)} {typeof t === "function" ? t("hi") : "-"}</p>;
}));

const word = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const languages = { ...i18nRuntime(defineI18n({ languages: ["en", "de", "it"], defaultLanguage: "en", localePrefix: "never" } as never)), messages: { en: { hi: "hi" }, de: { hi: "hallo" }, it: { hi: "ciao" } } };
const stated = tenantMemory(() => ({}));
const app = (kind: "tenants" | "sites"): Partial<KeepWiring> =>
  kind === "tenants"
    ? { tenantOf: (req) => stated(req.headers.get(TENANT_HEADER)!), siteFor: (req) => stated(req.headers.get(TENANT_HEADER)!).tenant as never }
    : { siteId: (req) => req.headers.get(SITE_HEADER)!, siteFor: (req) => ({ id: req.headers.get(SITE_HEADER)!, origin: "https://x.example" }) as never };
function open(kind: "tenants" | "sites", more: Partial<KeepWiring> = {}) {
  globalThis.__BORGO_TENANTS__ = kind === "tenants";
  const server = keepServer(slot, {
    asked: true, React, renderToReadableStream: null as never, dev: false, renderer: { engine: () => engine }, layers: () => undefined, tenantOf: null, siteId: null, siteFor: () => null,
    languages: languages as never, look: (req) => { const { theme, axes } = lookFromCookie(req.headers.get("cookie")); return { theme: theme as never, axes }; },
    render: true, api: base, apiDefaults: {}, retries: 0, apiFor: () => (async () => "in place") as never, log: () => {}, ...app(kind), ...more,
  });
  permissionSlot().current = () => server.permissions();
  return async (headers: Record<string, string>) => {
    const req = new Request("http://localhost/page", { headers: { "X-Borgo-Purged": "e.0", ...headers } });
    // a page that is in two of the three languages
    const res = await server.around(async () => {
      const owner = server.page({ module: { languages: ["en", "de"] }, layouts: [], pattern: "/page", file: "page.tsx" } as never, { has: () => false });
      return new Response((await collect(engine.renderToHtml(<>{All.map((One, i) => <One key={i} />)}</>, { layers: { plain: true }, owner }))).html);
    })(req);
    return (await res.text()).split("</p>");
  };
}

const first: Record<string, string> = {
  cookie: "user=ada; borgo_theme=dark", "X-Borgo-Session": word({ name: "ada" }), "X-Borgo-Locals": word({ plan: "a" }), [LANGUAGE_HEADER]: "en", "X-Borgo-Country": "IT", "X-Borgo-Page": "n1", "X-Forwarded-For": "1.1.1.1",
  "Accept-Language": "en", Authorization: "Bearer ada", "X-Request-Id": "n3", "User-Agent": "one", Referer: "http://a.example/", "X-Borgo-Shared-Nothing": "a",
};
const place = { tenants: { [TENANT_HEADER]: `n4.${word({ id: "a", origin: "https://a.example", data: { plan: 1 } })}` }, sites: { [SITE_HEADER]: "a" } };
const others: Record<string, string[]> = {
  cookie: ["user=bob; borgo_theme=dark", "user=ada; borgo_theme=light", ""], "X-Borgo-Session": [word({ name: "bob" }), ""], "X-Borgo-Locals": [word({ plan: "b" }), ""], [LANGUAGE_HEADER]: ["de", "it", ""], "X-Borgo-Country": ["DE"], "X-Borgo-Page": ["n2"], "X-Forwarded-For": ["2.2.2.2"],
  "Accept-Language": ["de"], Authorization: ["Bearer bob"], "X-Request-Id": ["n5"], "User-Agent": ["two"], Referer: ["http://b.example/"], "X-Borgo-Shared-Nothing": ["b"],
  [TENANT_HEADER]: [word({ id: "b", origin: "https://a.example", data: { plan: 1 } }), word({ id: "a", origin: "https://b.example", data: { plan: 1 } }), word({ id: "a", origin: "https://a.example", data: { plan: 2 } })].map((said) => `n6.${said}`),
  [SITE_HEADER]: ["b"],
};
for (const kind of ["tenants", "sites"] as const) {
  describe(`an app with ${kind}`, () => {
    const from = { ...first, ...place[kind] };
    for (const [name, values] of Object.entries(others)) {
      if (!(name in from)) continue;
      test(name, async () => {
        for (const value of values) {
          const to = { ...from, [name]: value };
          for (const [a, b] of [[from, to], [to, from]] as const) {
            const visit = open(kind);
            await visit(a);
            expect([value, await visit(b)]).toEqual([value, await open(kind)(b)]);
          }
        }
        globalThis.__BORGO_TENANTS__ = undefined;
      });
    }
  });
}
test("the language of the page is the one the api is told", async () => {
  const html = (await open("sites")({ ...first, ...place.sites, [LANGUAGE_HEADER]: "it" })).join();
  expect(html).toContain("x-borgo-language");
  // the name of the page in hand goes only with what is that visitor's
  expect([...html.matchAll(/x-borgo-page&quot;,&quot;[^&]+/g)].map(([said]) => said)).toEqual(PER.map((per) => `x-borgo-page&quot;,&quot;${per.includes("visitor") ? "a name" : "-"}`));
  expect(html).not.toMatch(/&quot;it&quot;/);
  globalThis.__BORGO_TENANTS__ = undefined;
});
test("a request that names one site and whose page is another's is refused, and nothing kept", async () => {
  const lines: string[] = [];
  const visit = open("sites", { siteFor: () => ({ id: "b", origin: "https://b.example" }) as never, log: (line) => void lines.push(line) });
  await visit({ ...first, ...place.sites }).catch(() => {});
  expect(lines.join()).toContain("the request is for the site a and its page for b");
  globalThis.__BORGO_TENANTS__ = undefined;
});
