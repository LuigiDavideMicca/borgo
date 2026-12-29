import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { cardRoutes } from "../src/card-routes";
import { tenantsRefusal } from "../src/export";
import { defineFeeds } from "../src/feeds";
import { useSite, useTenant } from "../src/index";
import { feedLinks, siteFileRoutes } from "../src/metadata-routes";
import { placeFact } from "../src/tenants";
import { readTenant, refuseWithTenants, TENANT_HEADER, TENANT_TEMPLATE_ORIGIN, tenantMemory, tenantName, tenantStyle } from "../src/tenants-server";
import { forwardedClient, NONCE_SLOT, prepareShell, runPropsRequest } from "../src/util";

const state = (said: Record<string, unknown>, name = "4f2a") => `${name}.${Buffer.from(JSON.stringify(said)).toString("base64url")}`;
const acme = { id: "acme", origin: "https://acme.example", data: { name: "Acme", tags: ["a"] }, theme: [["--brand", "#aa0011"]] };

afterEach(() => {
  globalThis.__BORGO_TENANTS__ = undefined;
});

describe("what the front states", () => {
  test("is read whole, and is nobody's to change", () => {
    const { tenant, theme, stamp } = readTenant(state(acme));
    expect(tenant).toEqual({ id: "acme", origin: "https://acme.example", data: { name: "Acme", tags: ["a"] } });
    expect(theme).toEqual([["--brand", "#aa0011"]]);
    expect(stamp).toMatch(/^[a-z0-9]+$/);
    // one page's loader writing on it would be read by the next request
    const data = tenant.data as { name: string; tags: string[] };
    expect(() => (data.name = "Globex")).toThrow();
    expect(() => data.tags.push("b")).toThrow();
  });

  test.each([["nothing", ""], ["no json", "4f2a.!!"], ["no id", state({ origin: "https://a.example" })], ["no origin", state({ id: "a" })]])("with %s it is an error, and never a tenant", (_, said) => {
    expect(() => readTenant(said)).toThrow();
  });

  test("the stamp is of the configuration too, and not of the name of one page", () => {
    const one = readTenant(state(acme)).stamp;
    expect(readTenant(state(acme, "99ff")).stamp).toBe(one);
    expect(readTenant(state({ ...acme, data: { name: "Acme 2" } })).stamp).not.toBe(one);
    expect(readTenant(state({ ...acme, theme: [] })).stamp).not.toBe(one);
    expect(readTenant(state({ ...acme, id: "b" })).stamp).not.toBe(one);
  });

  test("an api call carries the name back, and not the rest, and nothing outside render mode", () => {
    const req = new Request("http://x/", { headers: { [TENANT_HEADER]: state(acme) } });
    expect(forwardedClient(req, true)[TENANT_HEADER]).toBe("4f2a");
    expect(forwardedClient(req, false)).toEqual({});
    expect(tenantName("4f2a")).toBe("4f2a");
  });

  test("what is made of a tenant is made once, and for so many at most", () => {
    let made = 0;
    const world = tenantMemory(({ tenant }) => ({ made: ++made, of: tenant.id }), 2);
    expect(world(state(acme)).made).toBe(1);
    expect(world(state(acme, "77aa")).made).toBe(1);
    const b = state({ ...acme, id: "b" });
    const c = state({ ...acme, id: "c" });
    expect([world(b).of, world(state(acme)).of, world(c).of]).toEqual(["b", "acme", "c"]);
    // b was the one unused the longest
    expect([world(state(acme)).made, world(b).made]).toEqual([1, 4]);
    // renamed: another entry, never the one that was kept
    expect(world(state({ ...acme, data: { name: "New" } })).tenant.data).toEqual({ name: "New" });
  });
});

describe("the theme", () => {
  test("is a rule on :root, after the shell's own, under the document's nonce", () => {
    const style = tenantStyle([["--brand", "#aa0011"], ["--radius", "4px"]], NONCE_SLOT);
    expect(style).toBe(`<style${NONCE_SLOT} data-borgo-tenant>:root{--brand:#aa0011;--radius:4px}</style>`);
    expect(tenantStyle([], NONCE_SLOT)).toBe("");
    const shell = prepareShell(`<html><head><title>t</title>${style}</head><body><!--app--><!--props--></body></html>`, false);
    expect(JSON.stringify(shell)).toContain("--brand:#aa0011");
  });

  test("a value that would leave the rule is left out here too", () => {
    expect(tenantStyle([["--a", "red</style><script>"], ["--b", "red;} body{x:y"], ["color", "red"], ["--ok", "red"]], "")).toBe("<style data-borgo-tenant>:root{--ok:red}</style>");
  });
});

describe("an app with tenants", () => {
  const { tenant } = readTenant(state(acme));

  test("reads it as tenant, and an app with sites.ts as site: never both", () => {
    const site = { id: "a", origin: "https://a.example", data: null };
    expect(placeFact(site)).toEqual({ site } as never);
    globalThis.__BORGO_TENANTS__ = true;
    expect(placeFact(tenant as never)).toEqual({ tenant } as never);
    expect(placeFact(null)).toEqual({} as never);
  });

  test("has no sites.ts and no origin of its own", () => {
    expect(() => refuseWithTenants({ sites: {} })).toThrow("both say whose a host is");
    expect(() => refuseWithTenants({ i18n: { origin: "https://a.example" }, feeds: { origin: "https://a.example" } })).toThrow("i18n.ts, feeds.ts: origin");
    expect(() => refuseWithTenants({ i18n: {}, sitemap: null })).not.toThrow();
    expect(() => cardRoutes({ routes: [{ pattern: "/", file: "index.tsx", module: { card: { kind: "borgo-card", render: () => createElement("p"), alt: "a", origin: "https://a.example" } }, layouts: [] }] as never, i18n: null, sitemap: null, redirects: null, origin: TENANT_TEMPLATE_ORIGIN, perSite: true, routeGuard: () => null, pathGuard: () => false, isPublicFile: () => false, publicDirHolds: () => false, warn: () => {} } as never)).toThrow("tenant");
  });

  test("its feeds are written for the tenant asked for, and the boot's table asks for no title", async () => {
    globalThis.__BORGO_TENANTS__ = true;
    let asked = 0;
    const feeds = defineFeeds({ feeds: [{ path: "/news.xml", title: ({ tenant }) => (asked++, (tenant!.data as { name: string }).name), description: ({ tenant }) => tenant!.id, items: () => [] }] });
    const files = { routes: [], i18n: null, feeds };
    expect(feedLinks({ ...files, origin: TENANT_TEMPLATE_ORIGIN, template: true }).shell).toBe("");
    expect(siteFileRoutes({ ...files, origin: TENANT_TEMPLATE_ORIGIN, template: true }).policies.map((p) => p.pattern)).toEqual(["/news.xml"]);
    expect(asked).toBe(0);
    const own = { ...files, origin: tenant.origin, site: tenant as never };
    expect(feedLinks(own).shell).toContain('title="Acme" href="https://acme.example/news.xml"');
    const body = await (await siteFileRoutes(own).match("/news.xml")!({ api: null as never, apiUrl: "" })).text();
    expect(body).toContain("<title>Acme</title>");
    expect(body).toContain("<description>acme</description>");
  });
});

test("useTenant and useSite with no react registered say what to do", () => {
  expect(() => useTenant()).toThrow();
  expect(() => useSite()).toThrow();
});

test("the data of a navigation says which tenant it is of, beside the build", async () => {
  const options = { build: "client.js", sendJson: (_: Request, value: unknown) => Response.json(value), runLoader: async () => ({}) };
  const ask = async (more: object) => ((await runPropsRequest(new Request("http://x/?__borgo=props"), { file: "a.tsx", module: {}, layouts: [] } as never, {}, { ...options, ...more } as never)).json() as Promise<{ build: string }>);
  expect((await ask({})).build).toBe("client.js");
  expect((await ask({ buildFor: () => "client.js#acme" })).build).toBe("client.js#acme");
});

test("borgo export is refused in an app with tenants, before it builds", () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-tenants-"));
  try {
    expect(tenantsRefusal(join(dir, "tenants.json"))).toBeNull();
    writeFileSync(join(dir, "tenants.json"), "{}");
    expect(tenantsRefusal(join(dir, "tenants.json"))).toContain("serve it with borgo start");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const source = readFileSync(join(import.meta.dir, "../src/export.ts"), "utf8");
  const site = source.slice(source.indexOf("export async function exportSite"));
  expect(site.indexOf("tenantsRefusal()")).toBeGreaterThan(site.indexOf("runBorgogen()"));
  expect(site.indexOf("tenantsRefusal()")).toBeLessThan(site.indexOf("buildAssets("));
});
