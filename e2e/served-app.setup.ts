import { expect, test } from "@playwright/test";

// Outside CI, playwright reuses a server already answering on the example's
// port and never asks what it is: another checkout's build, a dev server, or
// another app altogether ran the whole suite and failed it in a hundred ways
// that all looked like regressions. The webServer of playwright.config.ts
// plants BORGO_PUBLIC_APP_NAME=tasks-e2e, which no other server renders: one
// that does not is refused here, once, by name, before any spec runs.
test("the server on the example's port is the example, built for this suite", async ({ request, baseURL }) => {
  let body = "";
  try {
    const res = await request.get("/");
    body = await res.text();
  } catch (error) {
    throw new Error(`nothing answered ${baseURL}: ${error}`);
  }
  expect(
    body.includes(">tasks-e2e<"),
    `${baseURL} is answered by a server this suite did not start - it does not render BORGO_PUBLIC_APP_NAME=tasks-e2e. ` +
      "stop it, or run the suite on other ports with BORGO_E2E_PORT and BORGO_E2E_API_PORT",
  ).toBe(true);
});
