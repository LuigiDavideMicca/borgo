// The kept part of a page with its live parts is the page as it is drawn whole,
// for every way a live component may stand in one.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { builtApp, servable, type Served } from "./built-app";

setDefaultTimeout(60_000);

const SHAPES: Record<string, string> = {
  "between texts": `<p>a<Text of="x" />b</p>`,
  "text beside text": `<p>{"a"}{"b"}<Text of="x" /><Text of="y" />{"c"}</p>`,
  "first and last": `<><Who /><p>x</p><Who /></>`,
  alone: `<Who />`,
  "a row of a table": `<table><tbody><tr><td>1</td></tr><Row n={2} /><tr><td>3</td></tr></tbody></table>`,
  "a list": `<ul>{[1, 2, 3, 4, 5, 6].map((n) => <Item key={n} n={n} />)}</ul>`,
  "in a list of lists": `<div>{[[<Who key="a" />, "t"], [<Text key="b" of="z" />]]}</div>`,
  nothing: `<p>a<Nothing />b</p>`,
  "beside what was there": `<p>é漢字😀<Text of="😀é" />\\u2028😀</p>`,
  "in a suspense": `<Suspense fallback={<i>f</i>}><p>s</p><Who /></Suspense>`,
  "in one that waits": `<Suspense fallback={<i>f</i>}><Wait><Who /></Wait></Suspense>`,
  "marks in the page's text": `<div dangerouslySetInnerHTML={{ __html: "<!--ls0--><!--le0--><!--lz--><!--bl:0--><template>x</template>" }} /><Text of={"<!--s0-->"} /><p>{"<!--e0-->"}</p>`.replace(/^/, "<>").replace(/$/, "</>"),
  ids: `<><Id /><Who /><Id /><Many /><Id /></>`,
  pre: `<pre>{"\\n"}a<Text of={"\\nx\\n"} /></pre>`,
  "many of them": `<div>{Array.from({ length: 60 }, (_, n) => <span key={n}>{n}<Text of={String(n)} /></span>)}</div>`,
  "large, between small": `<><Text of={"y".repeat(1500)} /><p>{"z".repeat(70_000)}</p><Who /></>`,
};

const names = Object.keys(SHAPES);
const body = (kept: boolean) => `import { Suspense, useId } from "react";
import { Text, Who, Row, Item, Nothing, Many } from "../${"lib"}/parts";
export const hydrate = false;
${kept ? 'export const revalidate = "manual";\nexport const cacheQuery = ["q"];' : ""}
export const loader = async (ctx: any) => ({ q: Number(new URL(ctx.request.url).searchParams.get("q")) });
const Id = () => <i id={useId()} />;
const Wait = async ({ children }: any) => (await Bun.sleep(5), <div>{children}</div>);
const shapes = [${names.map((name) => `() => ${SHAPES[name]}`).join(",\n")}];
export default ({ q }: any) => <main>{shapes[q]!()}</main>;
`;
const app = builtApp("live-corpus", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>c</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "livecorpus/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"net/http"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct { Name string \`json:"name"\` }

//borgo:route POST /api/login/{name}
func login(w http.ResponseWriter, r *http.Request) {
	if err := borgo.SetSession(w, User{r.PathValue("name")}, time.Hour); err != nil {
		borgo.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	borgo.JSON(w, http.StatusOK, true)
}
`,
  "lib/parts.tsx": `import { useId } from "react";
import { live } from "borgo-framework/keep";
const who = (session: any) => session?.name ?? "nobody";
export const Text = live("text", { fallback: "waiting" }, ({ of }: { of: string }, { session }) => of + who(session));
export const Who = live("who", { fallback: <b>?</b> }, (_: object, { session }) => <><b>{who(session)}</b> & <i>{"<&>"}</i></>);
export const Row = live("row", { fallback: <tr><td>?</td></tr> }, ({ n }: { n: number }, { session }) => <tr><td>{n}</td><td>{who(session)}</td></tr>);
export const Item = live("item", { fallback: <li>?</li> }, ({ n }: { n: number }, { session }) => <li>{n} {who(session)}</li>);
export const Nothing = live("nothing", { fallback: <b>?</b> }, () => null);
const Sub = () => <u id={useId()} />;
export const Many = live("many", { fallback: null }, () => <div><Sub /><Sub /></div>);
`,
  "pages/index.tsx": `export const hydrate = false;\nexport default () => <main />;\n`,
  "pages/kept.tsx": body(true),
  "pages/whole.tsx": body(false),
}, { BORGO_ENGINE: "2" });

describe.skipIf(!servable)("kept part and live parts, against the page drawn whole", () => {
  let web: Served;
  let ada = "";
  beforeAll(async () => {
    await app.make();
    web = await app.serve();
    ada = await web.login("ada");
  }, 300_000);
  afterAll(async () => (await web.stop(), app.clean()), 60_000);

  const same = (html: string) => html.replaceAll("<!-- -->", "").replace(/ id="[^"]*"/g, ' id=""').replace(/(<!--~\/?\w+)\.\w+(?=-->)/g, "$1");
  for (const [n, name] of names.entries()) {
    test(name, async () => {
      await web.kept(`/kept?q=${n}`);
      for (const cookie of [ada, ""]) {
        // (compressed as a browser asks for it, and as it is)
        for (const coding of ["gzip", "identity"]) {
          const [parts, whole] = [await web.get(`/kept?q=${n}`, cookie, { headers: { "Accept-Encoding": coding } }), await web.get(`/whole?q=${n}`, cookie)];
          expect([parts.status, parts.cache]).toEqual([200, "hit"]);
          // (drawn whole, a part that waits streams in at the end: the kept page has waited for it)
          const wanted = name === "in one that waits" ? `<main><!--$--><div><b>${cookie ? "ada" : "nobody"}</b> &amp; <i>&lt;&amp;&gt;</i></div><!--/$--></main>` : same(whole.main);
          expect(same(parts.main)).toBe(wanted);
          if (name !== "nothing") expect(parts.main).toContain(cookie ? "ada" : "nobody");
          const ids = [...parts.main.matchAll(/ id="([^"]+)"/g)].map((one) => one[1]);
          expect(new Set(ids).size).toBe(ids.length);
        }
      }
    });
  }
});
