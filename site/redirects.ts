import { defineRedirects } from "borgo-framework";

// Addresses people guess, answered by the Go front from the route table
// before any page is rendered.
export const redirects = defineRedirects([
  { from: "/releases", to: "/changelog", status: 301 },
  { from: "/benchmark", to: "/benchmarks", status: 301 },
  { from: "/docs/migration-0.30", to: "/docs/upgrading", status: 301, override: true },
  { from: "/start", to: "/docs/getting-started", status: 301 },
  { from: "/github", to: "https://github.com/LuigiDavideMicca/borgo", status: 302 },
]);
