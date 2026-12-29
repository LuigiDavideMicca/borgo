// The server half of e2e/navigation-served.e2e.ts, and with BORGO_SERVED_APP=router or =over of e2e/navigation-router.e2e.ts and e2e/navigation-over.e2e.ts: an app built and served as it is deployed, with BORGO_NAVIGATION=1.
// With a folder it serves that one, built already; with none it writes and builds the app of navigation-doors.test.ts.
// Says where, and stops when its input ends - which it does however the spec ended
import { readFileSync } from "node:fs";
import { readNavigation } from "../../src/navigation-build";
import { navigationAppFiles } from "../fixtures/navigation-served-app";
import { navigationOverFiles } from "../fixtures/navigation-over-app";
import { navigationRouterFiles } from "../fixtures/navigation-router-app";
import { buildApp, removeApp, startApp } from "../served-app";

const given = process.argv[2];
const env = { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" };
const files = ({ router: navigationRouterFiles, over: navigationOverFiles }[process.env.BORGO_SERVED_APP ?? ""] ?? navigationAppFiles)();
const app = given ? { dir: given, env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", SESSION_SECRET: "served-app-secret-0123456789abcdef0123", ...env } } : await buildApp(files, env);
const over = async (code: number) => {
  await served?.stop();
  if (!given) await removeApp(app.dir);
  process.exit(code);
};
let served: Awaited<ReturnType<typeof startApp>> | undefined;
try {
  served = await startApp(app);
} catch (error) {
  console.error(error);
  await over(1);
}
const output = JSON.parse(readFileSync(`${app.dir}/.borgo/build-output.json`, "utf8")) as { files: string[] };
const islands = output.files.find((name) => /^islands-client-\w+\.js$/.test(name));
console.log("SERVED " + JSON.stringify({ base: served!.base, build: readNavigation(`${app.dir}/.borgo`)!.build, islands, pages: Object.keys(files).filter((file) => /^pages\/.*\.tsx$/.test(file)) }));
for await (const _ of process.stdin) void _;
await over(0);
