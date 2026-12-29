// The tenant of an app whose api says whose a host is (//borgo:tenant,
// docs/design/tenancy.md), as a page, a loader and the browser see it. Apart
// from tenants-server.ts, which reads it off the front's word: this file is in
// the types of every app
import type { TenantTypes } from "./index";
import type { Site } from "./sites";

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
