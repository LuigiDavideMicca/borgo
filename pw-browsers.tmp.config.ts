import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig({
  ...base,
  projects: [
    { name: "boundaries-firefox", testMatch: /boundaries-tree\.e2e\.ts$/, use: { browserName: "firefox" } },
    { name: "boundaries-webkit", testMatch: /boundaries-tree\.e2e\.ts$/, use: { browserName: "webkit" } },
  ],
});
