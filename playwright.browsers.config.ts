import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// The comparison pages (e2e/boundaries-tree.e2e.ts: borgo against plain React, page by page) in Firefox and in
// WebKit. Not part of the default run: the browsers must be installed, and one run of 1,139 tests is longer than
// a step should be - in four parts, one browser at a time:
//   BORGO_E2E_NO_APP=1 bunx playwright test --config=playwright.browsers.config.ts --project=boundaries-firefox --shard=1/4 --workers=4
// (two of these at once on one machine fail by the dozen, with pages closed and effects late: the runner, not
// the pages - each of those pages passes alone and in a run of its own)
export default defineConfig({
  ...base,
  projects: [
    { name: "boundaries-firefox", testMatch: /boundaries-tree\.e2e\.ts$/, use: { browserName: "firefox" } },
    { name: "boundaries-webkit", testMatch: /boundaries-tree\.e2e\.ts$/, use: { browserName: "webkit" } },
  ],
});
