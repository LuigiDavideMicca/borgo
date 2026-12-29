import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// The comparison pages (e2e/boundaries-tree.e2e.ts: borgo against plain React, page by page) in Firefox and in
// WebKit. Not part of the default run: the browsers must be installed, and one run of 1,139 tests is longer than
// a step should be - in four parts, one browser at a time:
//   BORGO_E2E_NO_APP=1 bunx playwright test --config=playwright.browsers.config.ts --project=boundaries-firefox --shard=1/4 --workers=4
// (27/12: one run of everything at once, on a machine busy with other work, was cut at ten minutes with 7
// failures in Firefox and 91 in WebKit - pages closed, effects late. None is the pages': each passes alone, three
// times over, and all four parts pass in both browsers, with four workers and with five)
export default defineConfig({
  ...base,
  // (each has a server of its own)
  webServer: undefined,
  projects: [
    { name: "boundaries-firefox", testMatch: /boundaries-tree\.e2e\.ts$/, use: { browserName: "firefox" } },
    { name: "navigation-firefox", testMatch: /navigation-client\.e2e\.ts$/, use: { browserName: "firefox" } },
    { name: "navigation-webkit", testMatch: /navigation-client\.e2e\.ts$/, use: { browserName: "webkit" } },
    { name: "navigation-router-firefox", testMatch: /navigation-(?:router|over|forms)\.e2e\.ts$/, use: { browserName: "firefox" } },
    { name: "navigation-router-webkit", testMatch: /navigation-(?:router|over|forms)\.e2e\.ts$/, use: { browserName: "webkit" } },
    { name: "boundaries-webkit", testMatch: /boundaries-tree\.e2e\.ts$/, use: { browserName: "webkit" } },
  ],
});
