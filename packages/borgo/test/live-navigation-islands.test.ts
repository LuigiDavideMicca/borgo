// The islands of a kept page's live parts, in the answer to a navigation: what an answer says of one goes to the
// visitor whose part holds it, and to nobody else - React's and another framework's. What the browser does with
// them is e2e/navigation-adapters.e2e.ts.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readNavigation, type NavigationRecord } from "../src/navigation-build";
import { builtApp, servable, type Served } from "./built-app";

setDefaultTimeout(60_000);
const modules = join(import.meta.dir, "../../../e2e/fixtures/client-entries/node_modules");
const page = (body: string) => `import { Holding, Isle, Late, Mine, Note } from "../lib/parts";\nexport const hydrate = false;\nexport const revalidate = "manual";\nexport default () => <main>${body}</main>;\n`;

const app = builtApp("live-isles", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>isles</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "liveisles/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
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
  "client.config.ts": `import { defineClient } from "borgo-framework";\nimport { svelte } from "borgo-framework/adapters/svelte";\nexport const client = defineClient({ adapters: [svelte()] });\n`,
  "islands/Says.tsx": `export default function Says({ says }: { says: string }) { return <button>{says}</button>; }\n`,
  "islands/Word.svelte": `<script>\n  let { says } = $props();\n</script>\n<button>{says}</button>\n<style>button { color: red }</style>\n`,
  "lib/parts.tsx": `import { Suspense } from "react";
import { Island } from "borgo-framework";
import { keep, live } from "borgo-framework/keep";
import Says from "../islands/Says";
const nameOf = (session: unknown) => (session as { name?: string } | null)?.name ?? "nobody";
const Fails = async () => { await Bun.sleep(5); throw new Error("on purpose"); };
export const Isle = ({ says }: { says: string }) => <><Island name="Says" component={Says} props={{ says: "react " + says }} /><Island name="Word" props={{ says: "svelte " + says }} /></>;
export const Holding = keep("holding", { revalidate: "manual" }, () => <Isle says="kept" />);
// ada may, the others may not - and theirs was begun before it was known
export const Mine = live("mine", { fallback: <em>sign in</em> }, ({ ms = 0 }: { ms?: number }, { session }) => (session ? <Its who={nameOf(session)} ms={ms} /> : <i>nobody is signed in</i>));
const Its = async ({ who, ms }: { who: string; ms: number }) => {
  await Bun.sleep(ms);
  return who === "ada" ? <Isle says={"mine " + who} /> : <Suspense fallback={<p>not for {who.length > 9 ? "you" : who}</p>}><Isle says="SECRET" /><Fails /></Suspense>;
};
export const Late = () => <Mine ms={600} />;
// what a visitor wrote, with the attributes a sanitizer lets through
export const Note = live("note", { fallback: null }, async (_: object, { session }) => {
  // (the last to be drawn: what the others began is known by then)
  await Bun.sleep(60);
  const said = nameOf(session);
  return said.startsWith("[") ? <>{(JSON.parse(said) as string[]).map((id, n) => <div key={n} {...{ "data-borgo-island": "Says", "data-borgo-iid": id }}>{id}</div>)}</> : <q>{said}</q>;
});
`,
  "pages/index.tsx": page(`<Isle says="page" /><Holding /><Mine /><Note /><p>end</p>`),
  "pages/late.tsx": page(`<p>first</p><Late />`),
}, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" }, modules);

describe.skipIf(!servable || !existsSync(modules))("the islands of a live part, in the answer to a navigation", () => {
  let web: Served;
  let record: NavigationRecord;
  const as: Record<string, string> = { "": "" };
  const nav = async (path: string, cookie: string) => {
    const got = await web.get(`${path}?__borgo=nav&__borgo_build=${record.build}`, cookie, { headers: { "X-Borgo-Nav": "1" } });
    const lines = got.text.trimEnd().split("\n").map((one) => JSON.parse(one) as any[]);
    const rows: Record<string, { says: string; file: string; css: string[]; line: number }> = {};
    for (const [at, line] of lines.entries()) {
      if (line[0] !== "i") continue;
      for (const [id, [, , props]] of Object.entries(line[4] as Record<string, [string, string, { says: string }]>)) {
        expect(rows[id]).toBeUndefined();
        rows[id] = { says: props.says, file: line[2], css: line[3], line: at };
      }
    }
    // the markers of borgo's, and those of what a visitor wrote: a div whose text is its id
    const markers: { id: string; line: number; posed: boolean }[] = [];
    const walk = (node: any, line: number) => {
      if (!Array.isArray(node)) return;
      const [, , given, text] = node;
      if (given && typeof given === "object" && "data-borgo-iid" in given) markers.push({ id: given["data-borgo-iid"], line, posed: text === given["data-borgo-iid"] });
      node.forEach((one) => walk(one, line));
    };
    for (const [at, line] of lines.entries()) if (line[0] !== "i") walk(line, at);
    return { ...got, lines, rows, markers, token: lines.find(([kind]) => kind === "n")![1] as string };
  };
  const kept = async (path: string) => {
    for (const until = Date.now() + 20_000; Date.now() < until; await Bun.sleep(150)) if ((await nav(path, "")).cache === "hit") return;
    throw new Error(`the answer of ${path} was never kept\n${web.said}`);
  };

  beforeAll(async () => {
    await app.make();
    web = await app.serve({}, "/late");
    record = readNavigation(`${app.dir}/.borgo`)!;
    for (const who of ["ada", "bob"]) as[who] = await web.login(who);
  }, 300_000);
  afterAll(async () => (await web?.stop(), app.clean()), 60_000);

  const both = (what: string) => [`react ${what}`, `svelte ${what}`];

  test("each visitor's part has the rows of its islands, and the copy those of all", async () => {
    await kept("/");
    const copies = new Set<string>();
    for (const [who, mine] of [["ada", both("mine ada")], ["bob", []], ["", []], ["ada", both("mine ada")]] as const) {
      const said = await nav("/", as[who]!);
      expect([who, said.cache]).toEqual([who, "hit"]);
      const ours = said.markers.filter((one) => !one.posed);
      expect([who, ours.map((one) => said.rows[one.id]?.says)]).toEqual([who, [...both("page"), ...both("kept"), ...mine]]);
      expect([who, Object.keys(said.rows).sort()]).toEqual([who, ours.map((one) => one.id).sort()]);
      // its row is there before it, and a file and a stylesheet with it where it is another framework's
      for (const { id, line } of ours) {
        const row = said.rows[id]!;
        expect([row.says, row.line < line, row.file !== "", row.css.length > 0]).toEqual([row.says, true, row.says.startsWith("svelte"), row.says.startsWith("svelte")]);
      }
      for (const never of ["SECRET", ...["ada", "bob"].filter((one) => one !== who)]) expect([who, never, new RegExp(`\\b${never}\\b`).test(said.text)]).toEqual([who, never, false]);
      copies.add(said.lines.filter(([kind]) => kind === "n").map((one) => JSON.stringify(one)).join());
    }
    expect(copies.size).toBe(1);
  });

  test("a part that comes after the page brings its rows with it", async () => {
    await kept("/late");
    for (const [who, mine] of [["ada", both("mine ada")], ["bob", []], ["", []]] as const) {
      const said = await nav("/late", as[who]!);
      expect([who, said.cache, said.markers.map((one) => said.rows[one.id]?.says), Object.keys(said.rows).length]).toEqual([who, "hit", [...mine], mine.length]);
      const drawn = said.lines.findIndex(([kind]) => kind === "n");
      for (const row of Object.values(said.rows)) expect(row.line).toBeGreaterThan(drawn);
      expect(said.text).not.toContain("SECRET");
    }
  });

  test("what a visitor wrote is no marker: not of an island thrown away in it, nor of one of the page", async () => {
    await kept("/");
    const seen = await nav("/", "");
    const { token } = seen;
    const own = (await nav("/", as.ada!)).markers.filter((one) => !one.posed).map((one) => one.id);
    // (as the islands of ada's part are called, and those that would come after)
    const guessed = [1, 2].flatMap((part) => Array.from({ length: 16 }, (_, n) => `${token}l${part}R${(n + 1).toString(32)}`));
    expect(own.slice(-2)).toEqual(guessed.slice(0, 2));
    for (const ids of [guessed, own]) {
      const posed = await nav("/", await web.login(encodeURIComponent(JSON.stringify(ids))));
      expect(posed.cache).toBe("hit");
      const wrote = posed.markers.filter((one) => one.posed);
      expect(wrote).toHaveLength(ids.length);
      expect(posed.text.match(/[^"]*SECRET/g) ?? []).toEqual([]);
      expect(wrote.filter((one) => posed.rows[one.id])).toEqual([]);
    }
  });
});
