// the app's packages, in the order they apply. The path is the one this
// fixture has where the spec copies it: examples/tasks/borgo-packages-*/
//
// What the app takes of each - addresses, policy, head tags, routes, tables -
// is packages.lock.json beside this file, written by `borgo packages accept`
import { definePackages } from "borgo-framework";
import analytics from "../../analytics/index";

export default definePackages([analytics({ mount: "/analytics", script: "https://stats.example.com/s.js" })]);
