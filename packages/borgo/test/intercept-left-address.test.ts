// An interceptor is code of the folder of the page being left, and a rule over
// that folder may be written on `request.url` as on `url` or `params`: the
// request it is given says the address being left, whoever asks and by whichever
// door - the props a hydrated page fetches, or a navigation by data.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { readNavigation } from "../src/navigation-build";
import { builtApp, servable, type Served } from "./built-app";
import { until } from "./patience";

setDefaultTimeout(60_000);

const SERVER = "export const hydrate = false;\n";
const LAYOUT = "export default ({ children, modal }: any) => <section>{children}{modal}</section>;\n";
// the one rule, as it is written in three places: an address under /<area> is for whoever has the cookie
const rule = (area: string) => `new URL(request.url).pathname.split("/")[1] === "${area}" && !(request.headers.get("cookie") ?? "").includes("who=ada")`;
const AREAS = ["mw", "lay", "root", "once", "hand"];
const SAID: Record<string, string> = { mw: "in middleware.ts", lay: "in the guard of its layout", root: "in the guard of a layout both pages have", once: "in that guard, which reads the address through once()", hand: "in its layout, of what that guard handed down" };

const area = (name: string, layout: string): Record<string, string> => ({
  [`pages/${name}/_layout.tsx`]: `import { redirect } from "borgo-framework";\n${layout}${LAYOUT}`,
  [`pages/${name}/(@modal)/default.tsx`]: "export default () => null;\n",
  [`pages/${name}/index.tsx`]: "export default () => <main>hydrated</main>;\n",
  [`pages/${name}/server.tsx`]: `${SERVER}export default () => <main>server</main>;\n`,
  [`pages/${name}/(@modal)/(..)doc/[id].tsx`]: `export const loader = ({ params }: any) => (console.log("RAN ${name} doc"), { word: "over-${name}-" + params.id });\nexport default ({ word }: any) => <dialog open>{word}</dialog>;\n`,
  [`pages/${name}/(@modal)/(..)sheet/[id].tsx`]: `export const loader = ({ params }: any) => (console.log("RAN ${name} sheet"), { word: "over-${name}-" + params.id });\nexport default ({ word }: any) => <dialog open>{word}</dialog>;\n`,
});

// a page being left that refuses, in each way there is: in its guard, and in its loader after a cookie of the api's
const REFUSALS: Record<string, string> = { redirect: 'redirect("/login")', missing: "notFound()", forbidden: 'new Response("not for you", { status: 403 })', broken: '(() => { throw new Error("the left page fell"); })()' };
const refusing = ([how, answer]: [string, string]): Record<string, string> => ({
  ...area(`g${how}`, `import { notFound } from "borgo-framework";\nexport const guard = () => ${answer};\n`),
  ...area(`l${how}`, `import { notFound } from "borgo-framework";\nexport const loader = async ({ api }: any) => { await api("GET /api/x"); return ${answer}; };\n`),
});

const app = builtApp("intercept-left", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>left</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "interceptleft/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api\n\nimport (\n\t"net/http"\n\n\t"github.com/LuigiDavideMicca/borgo/v2"\n)\n\n//borgo:route GET /api/x\nfunc x(w http.ResponseWriter, r *http.Request) {\n\thttp.SetCookie(w, &http.Cookie{Name: "seen", Value: "left", Path: "/"})\n\tborgo.JSON(w, http.StatusOK, true)\n}\n\n//borgo:route GET /api/y\nfunc y(w http.ResponseWriter, r *http.Request) {\n\thttp.SetCookie(w, &http.Cookie{Name: "seen", Value: "target", Path: "/"})\n\tborgo.JSON(w, http.StatusOK, true)\n}\n`,
  "middleware.ts": `import { next, redirect } from "borgo-framework";\nexport const middleware = (request: Request) => (${rule("mw")} ? redirect("/login") : next());\n`,
  "pages/_layout.tsx": `import { redirect } from "borgo-framework";\nexport const guard = async ({ request, once }: any) => {
  if (${rule("root")}) return redirect("/login");
  const area = await once("area", () => new URL(request.url).pathname.split("/")[1]);
  return area === "once" && !(request.headers.get("cookie") ?? "").includes("who=ada") ? redirect("/login") : { area };
};\nexport default ({ children }: any) => <div>{children}</div>;\n`,
  "pages/index.tsx": "export default () => <main>home</main>;\n",
  "pages/login.tsx": "export default () => <main>login</main>;\n",
  "pages/mark/[id].tsx": `${SERVER}export const loader = ({ params }: any) => (console.log("MARK " + params.id + ";"), {});\nexport default () => <main>mark</main>;\n`,
  "pages/doc/[id].tsx": `import { redirect } from "borgo-framework";\nexport const loader = async ({ params, api }: any) => (await api("GET /api/y"), params.id === "closed" ? redirect("/login?of=target") : { word: "the page" });\nexport default ({ word }: any) => <main>{word}</main>;\n`,
  "pages/sheet/[id].tsx": `import { redirect } from "borgo-framework";\n${SERVER}export const loader = async ({ params, api }: any) => (await api("GET /api/y"), params.id === "closed" ? redirect("/login?of=target") : { word: "the page" });\nexport default ({ word }: any) => <main>{word}</main>;\n`,
  ...Object.assign({}, ...Object.entries(REFUSALS).map(refusing)),
  ...area("mw", ""),
  ...area("lay", `export const guard = ({ request }: any) => (${rule("lay")} ? redirect("/login") : undefined);\n`),
  ...area("root", ""),
  ...area("once", ""),
  ...area("hand", `export const guard = ({ request, guarded }: any) => (guarded.area === "hand" && !(request.headers.get("cookie") ?? "").includes("who=ada") ? redirect("/login") : undefined);\n`),
}, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" });

describe.skipIf(!servable)("a rule on request.url over the page being left", () => {
  let at: Served;
  let build = "";
  beforeAll(async () => {
    await app.make();
    at = await app.serve();
    build = readNavigation(join(app.dir, ".borgo"))!.build;
  }, 300_000);
  afterAll(() => app.clean(), 60_000);

  // What the renderer wrote for one answer: all that stands before the line of a page asked for after it, which
  // comes by the same pipe
  let marks = 0;
  const saidFor = async (before: number) => {
    const mark = `MARK ${++marks};`;
    await at.get(`/mark/${marks}`);
    await until(mark, () => at.said.includes(mark, before));
    return at.said.slice(before, at.said.indexOf(mark, before));
  };
  const ran = async (ask: () => Promise<{ text: string }>) => {
    const before = at.said.length;
    const { text } = await ask();
    return { text, ran: (await saidFor(before)).match(/RAN \w+ \w+/g) ?? [] };
  };
  const props = (from: string, cookie: string) => ran(() => at.get(`/doc/7?__borgo=props&__borgo_from=${encodeURIComponent(from)}`, cookie));
  const nav = (from: string, cookie: string) => ran(() => at.get(`/sheet/7?__borgo=nav&__borgo_build=${build}&__borgo_from=${encodeURIComponent(from)}`, cookie, { headers: { "X-Borgo-Nav": "1" } }));

  for (const name of AREAS) {
    test(`${SAID[name]}: a stranger's request runs no interceptor, by either door and in any spelling`, async () => {
      for (const page of ["", "/server", "/", "/server/", "/%73erver", "?x=1", "/server#a"]) {
        for (const door of [props, nav]) {
          const { text, ran } = await door(`/${name}${page}`, "");
          expect({ door: door.name, page, ran, over: text.includes("over-") }).toEqual({ door: door.name, page, ran: [], over: false });
        }
      }
      // (the first letter of the folder, as no document is ever asked)
      for (const door of [props, nav]) expect((await door(`/%${name.charCodeAt(0).toString(16)}${name.slice(1)}`, "")).ran).toEqual([]);
      // whoever may be there is shown it
      const own = await props(`/${name}`, "who=ada");
      expect({ ran: own.ran, props: JSON.parse(own.text).props }).toEqual({ ran: [`RAN ${name} doc`], props: { word: `over-${name}-7` } });
      const lines = await nav(`/${name}/server`, "who=ada");
      expect({ ran: lines.ran, over: lines.text.includes(`over-${name}-7`) }).toEqual({ ran: [`RAN ${name} sheet`], over: true });
    });
  }

  for (const how of Object.keys(REFUSALS)) {
    test(`a page being left that is ${how} has nothing shown over it: the page asked for is opened by its own rules`, async () => {
      for (const name of [`g${how}`, `l${how}`]) {
        for (const [door, target, from] of [["props", "doc", `/${name}`], ["nav", "sheet", `/${name}/server`]] as const) {
          const ask = (id: string) =>
            at.get(`/${target}/${id}?__borgo=${door}${door === "nav" ? `&__borgo_build=${build}` : ""}&__borgo_from=${encodeURIComponent(from)}`, "", { headers: door === "nav" ? { "X-Borgo-Nav": "1" } : {} });
          const before = at.said.length;
          const open = await ask("7");
          let said = await saidFor(before);
          // (an error is written by the other pipe)
          if (how === "broken") await until("the error of the page being left", () => (said = at.said.slice(before)).includes("the left page fell"));
          expect({ name, door, status: open.status, own: open.text.includes("the page"), over: open.text.includes("over-") || open.text.includes('"slot"'), login: open.text.includes("/login") }).toEqual({ name, door, status: 200, own: true, over: false, login: false });
          expect([name, door, said.includes("RAN "), said.includes("the left page fell")]).toEqual([name, door, false, how === "broken"]);
          // what the api set for the visitor before the refusal is theirs all the same, and the target's comes after it:
          // of two of one name the browser keeps the later
          const seen = open.headers.getSetCookie().flatMap((cookie) => /^seen=(\w+)/.exec(cookie)?.[1] ?? []);
          expect([name, door, seen]).toEqual([name, door, name[0] === "l" ? ["left", "target"] : ["target"]]);
          // and a refusal of the target's own is still the answer
          const closed = await ask("closed");
          expect([name, door, `${closed.headers.get("location") ?? ""} ${closed.text}`.includes("/login?of=target"), closed.text.includes("the page")]).toEqual([name, door, true, false]);
        }
      }
    });
  }
});
