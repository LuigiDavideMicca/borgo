// the app's packages, in the order they apply. The path is the one this
// fixture has where the spec copies it: examples/tasks/borgo-packages-*/
import { accept, definePackages } from "borgo-framework";
import analytics from "../../analytics/index";

export default definePackages([
  accept(analytics({ mount: "/analytics", script: "https://stats.example.com/s.js" }), {
    csp: { "script-src": ["https://stats.example.com"], "connect-src": ["https://stats.example.com"] },
  }),
]);
