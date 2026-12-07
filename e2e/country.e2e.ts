import { expect, test } from "@playwright/test";

// the visitor's country through the real front: BORGO_COUNTRY_HEADER is
// CF-IPCountry and BORGO_GEOIP_DB the test database (playwright.config.ts),
// where 127.0.0.0/8 is SM. The run's peer is loopback, which the default
// BORGO_TRUSTED_PROXIES trusts, so the header is believed here; country_test.go
// holds the refusal from a peer it does not trust

const read = async (request: import("@playwright/test").APIRequestContext, headers: Record<string, string>) => {
  const res = await request.get("/where", { headers });
  expect(res.status()).toBe(200);
  const html = await res.text();
  const pick = (id: string) => new RegExp(`data-testid="${id}">([^<]*)<`).exec(html)?.[1];
  return {
    middleware: res.headers()["x-country"],
    loader: pick("loader-country"),
    api: pick("api-country"),
    leaked: res.headers()["x-borgo-country"],
  };
};

test("middleware.ts, the loader and the api the loader calls read the country the proxy stated", async ({ request }) => {
  expect(await read(request, { "CF-IPCountry": "it" })).toEqual({ middleware: "IT", loader: "IT", api: "IT", leaked: undefined });
});

test("without the header the database answers", async ({ request }) => {
  expect(await read(request, {})).toEqual({ middleware: "SM", loader: "SM", api: "SM", leaked: undefined });
});

test("a header that names no country falls through to the database", async ({ request }) => {
  expect(await read(request, { "CF-IPCountry": "XX" })).toEqual({ middleware: "SM", loader: "SM", api: "SM", leaked: undefined });
  expect(await read(request, { "CF-IPCountry": "T1" })).toEqual({ middleware: "SM", loader: "SM", api: "SM", leaked: undefined });
});

test("the front's own header, sent by a client, is nobody's word", async ({ request }) => {
  expect(await read(request, { "X-Borgo-Country": "FR" })).toEqual({ middleware: "SM", loader: "SM", api: "SM", leaked: undefined });
});

test("a browser's own api call reads it too", async ({ request }) => {
  const res = await request.get("/api/country", { headers: { "CF-IPCountry": "DE" } });
  expect(await res.json()).toEqual({ country: "DE" });
});

test("a cached page's copy is rendered for nobody", async ({ request }) => {
  for (const country of ["IT", "DE"]) {
    const res = await request.get("/where-cached", { headers: { "CF-IPCountry": country } });
    expect(res.status()).toBe(200);
    expect(await res.text()).toContain('data-testid="cached-country">unknown<');
  }
});
