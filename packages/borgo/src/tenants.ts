// The tenants of an app whose api says whose a host is (//borgo:tenant,
// docs/design/tenancy.md), as the render service sees them. The go front
// decided the tenant from the request's Host before anything else and states
// it here; nothing in this process decides one, and nothing falls back to
// one. In the browser the document says it, and a tab stays with it.
import type { TenantTypes } from "./index";
import type { Site } from "./sites";

// <a name only this boot of the front knows>.<base64url of the public half>
export const TENANT_HEADER = "X-Borgo-Tenant";
export const TENANT_SCRIPT_ID = "borgo-tenant";

// the type of the public configuration, as borgogen read it off the function
// of //borgo:tenant
export type TenantData = TenantTypes extends { data: infer D } ? D : unknown;

export type Tenant<D = TenantData> = {
  id: string;
  origin: string;
  data: D;
};

// what a loader, an action, a guard, a head, middleware.ts, a card and the
// files of the app are handed: present in an app with tenants, whose type
// says so, and absent in any other
export type TenantFact = TenantTypes extends { data: infer D } ? { tenant: Tenant<D> } : { tenant?: Tenant };

declare global {
  // whether the app has tenants: the build answers it in the browser's
  // bundle (tenantsDefine), the server sets it at boot. A site and a tenant
  // travel the same way, and never in one app
  var __BORGO_TENANTS__: boolean | undefined;
}

// the site of sites.ts or the tenant, under the name the app reads it by
export const placeFact = (place: Site | null | undefined): { site: Site } & TenantFact =>
  (!place ? {} : globalThis.__BORGO_TENANTS__ === true ? { tenant: place } : { site: place }) as unknown as { site: Site } & TenantFact;

// written by borgogen for an app whose api says whose a host is
export const TENANTS_FILE = ".borgo/tenants.json";

// what the table of addresses is made with at boot, where there is no tenant
// yet: no answer is written under it
export const TENANT_TEMPLATE_ORIGIN = "https://tenant.invalid";

type Declares = { origin?: string } | null | undefined;

// one origin declared for everybody would be every customer's, and a site is
// a list fixed by the build: an app has the one or the other
export function refuseWithTenants(files: { sites?: unknown; i18n?: Declares; sitemap?: Declares; feeds?: Declares; llms?: Declares }): void {
  if (files.sites) {
    throw new Error("sites.ts and tenants (//borgo:tenant in api/) in one app: both say whose a host is. sites.ts is a list fixed by the build, tenants are data; keep one, and make what the sites differ in the tenants' configuration");
  }
  const named = (["i18n", "sitemap", "feeds", "llms"] as const).filter((name) => files[name]?.origin);
  if (named.length) throw new Error(`${named.map((name) => `${name}.ts`).join(", ")}: origin - in an app with tenants everything is written under the origin of the tenant; leave origin out`);
}

export const tenantsDefine = (tenants: boolean): Record<string, string> => ({ "globalThis.__BORGO_TENANTS__": tenants ? "true" : "false" });

// the name alone, which is what goes back to the front with an api call: it
// holds the rest already
export const tenantName = (stated: string): string => stated.split(".", 1)[0]!;

export type StatedTenant = {
  tenant: Tenant<unknown>;
  theme: ReadonlyArray<readonly [string, string]>;
  // of everything the document and the page read of the tenant: a tab whose
  // stamp is not the answer's was served for another tenant, or for this one
  // as it was before
  stamp: string;
};

export function readTenant(stated: string): StatedTenant {
  const said = stated.slice(stated.indexOf(".") + 1);
  const { id, origin, data, theme } = JSON.parse(Buffer.from(said, "base64url").toString("utf8")) as { id?: unknown; origin?: unknown; data?: unknown; theme?: unknown };
  if (typeof id !== "string" || !id || typeof origin !== "string" || !origin) throw new Error("the front states a tenant with no id or no origin");
  return {
    // one object for every request of the tenant: what one page writes on it
    // another would read
    tenant: deepFreeze({ id, origin, data: data ?? null }),
    theme: Array.isArray(theme) ? (theme as Array<[string, string]>) : [],
    stamp: Bun.hash(said).toString(36),
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

// The tenant's custom properties, last in the head so that they win over the
// stylesheet's :root. The front refused any value that could leave a
// declaration (tenants.go); < is checked again where it is written into html
export function tenantStyle(theme: StatedTenant["theme"], nonceSlot: string): string {
  const said = theme.filter(([name, value]) => /^--[A-Za-z0-9_-]+$/.test(name) && !/[<>{};]/.test(value));
  return said.length ? `<style${nonceSlot} data-borgo-tenant>:root{${said.map(([name, value]) => `${name}:${value}`).join(";")}}</style>` : "";
}

// what is made of a tenant once and read by all its requests: bounded, the
// one unused the longest leaves first. Keyed by the statement, so a tenant
// whose configuration changed is another entry
export function tenantMemory<W>(make: (stated: StatedTenant) => W, size = 512): (stated: string) => StatedTenant & W {
  const held = new Map<string, StatedTenant & W>();
  return (stated) => {
    const key = stated.slice(stated.indexOf(".") + 1);
    let one = held.get(key);
    if (one) held.delete(key);
    else {
      const read = readTenant(stated);
      one = { ...make(read), ...read };
    }
    held.set(key, one);
    if (held.size > size) held.delete(held.keys().next().value!);
    return one;
  };
}
