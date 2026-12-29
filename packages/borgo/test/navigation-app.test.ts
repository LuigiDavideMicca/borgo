import { expect, test } from "bun:test";
import { program } from "./ssr-string/run";

// The templates of a navigation by data as `borgo build` leaves them (docs/design/navigation-format.md, 2.5 and 4)
type Left = Record<string, string>;
const ON = { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1", BORGO_SSR: "", BORGO_STATIC: "" };
const build = (args: string[], env: Record<string, string> = ON): Promise<Left> => program("navigation-app", args, env, 100_000);
const record = (left: Left) => JSON.parse(left[".borgo/navigation.json"]!) as { build: string; routes: Record<string, string> };
const names = (left: Left) => Object.keys(left).filter((path) => /\/t-[^/]*\.json$/.test(path)).map((path) => path.split("/").pop()!);

let first: Left;
test("a page's file holds what everybody is drawn, and its name is in nothing a browser is given", async () => {
  first = await build(["nav-one"]);
  const { routes } = record(first);
  expect(Object.keys(routes)).toEqual(["guarded.tsx", "index.tsx"]);
  expect(names(first).sort()).toEqual(Object.values(routes).sort());
  const index = first[`public/assets/${routes["index.tsx"]}`]!;
  expect(index).toContain("THE LAYOUT");
  expect(index).toContain("EVERYBODY");
  expect(index).not.toContain("FOR SOME");
  expect(first[`public/assets/${routes["guarded.tsx"]}`]).toContain("BEHIND A GUARD");
  // a page behind a guard has its words in a file anybody may ask for by name: so nobody is told the name but by an
  // answer that passed the guard. Everything under public/ is served, .borgo/ is not
  const told = Object.entries(first).filter(([, text]) => Object.values(routes).some((name) => text.includes(name) || text.includes(name.slice(2, 22)))).map(([path]) => path);
  expect(told.sort()).toEqual([".borgo/build-output.json", ".borgo/navigation.json"]);
  expect(first["public/assets/precache.json"]).toContain("/assets/");
  // what reads an answer is one file, whose name the build's record says and nothing a page or the worker asks for
  const { client } = JSON.parse(first[".borgo/navigation.json"]!);
  expect(Object.keys(first).filter((path) => path.includes("/nav-"))).toEqual(["public/assets/" + client]);
  expect(first["public/assets/" + client]).toContain("innerHTML");
  expect(Object.entries(first).filter(([, text]) => text.includes(client)).map(([path]) => path).sort()).toEqual([".borgo/build-output.json", ".borgo/navigation.json"]);
  expect(Object.entries(first).filter(([path, text]) => path.startsWith("public/") && !/\/t-/.test(path) && /EVERYBODY|BEHIND A GUARD|FOR SOME/.test(text))).toEqual([]);
}, 120_000);

test("two builds of one source in two folders, with either line end, answer each other's tabs", async () => {
  const other = await build(["nav-another-folder", "crlf"]);
  expect(record(other)).toEqual(record(first));
}, 120_000);

test("the id is another one when a template, a component's file or the attributes of one change, and not when a loader does", async () => {
  const { build: id } = record(first);
  expect(record(await build(["nav-one", "lf", "EVERYBODY", "EVERYONE"])).build).not.toBe(id);
  expect(record(await build(["nav-one", "lf", "other {a}", "another {a}"])).build).not.toBe(id);
  expect(record(await build(["nav-one", "lf", "loader-1", "loader-2"])).build).toBe(id);
}, 240_000);

test("without its switch nothing is written, and the rest of the build is what it is beside it", async () => {
  const off = await build(["nav-one"], { ...ON, BORGO_NAVIGATION: "" });
  expect(names(off)).toEqual([]);
  expect(off[".borgo/navigation.json"]).toBeUndefined();
  expect(Object.keys(off).filter((path) => path.includes("/nav-"))).toEqual([]);
  // (the entry of a page has its client modules in an order that is one on every system only when a navigation asks)
  // (the hydrated pages go to pages by data with the switch: their own files are other ones, and so are their names)
  const rest = (left: Left) => Object.keys(left).filter((path) => !/navigation(?:-modules)?\.json$|\/t-|\/b-|\/nav-|boundaries|build-output|precache|\/client-\w+\.js|client-entry/.test(path)).map((path) => [path.replace(/translator-\w+/, "translator"), String(left[path]).replace(/(client|translator)-\w+|\bcreateRoot, |, createRoot\b/g, "$1")]);
  expect(rest(off)).toEqual(rest(first));
  const none = await build(["nav-one"], { ...ON, BORGO_ENGINE: "" });
  expect(names(none)).toEqual([]);
  expect(none[".borgo/navigation.json"]).toBeUndefined();
}, 240_000);
