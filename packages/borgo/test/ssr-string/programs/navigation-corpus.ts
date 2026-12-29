// Program of navigation-templates.test.ts: every case of the renderer's corpus, drawn from the templates of a
// navigation and the values of their holes, beside the same case as the renderer writes the module as written.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cases, resetCache, type Case } from "../corpus";
import { collect, GEN, renderToHtml, report, transform } from "../engine";
import { drawnFrom, register } from "../navigation-runtime";
// (whole milliseconds apart: parts that end together may come in either order)
(globalThis as any).__DELAY_SCALE = 0.5;

const RUNTIME = fileURLToPath(new URL("../navigation-runtime.ts", import.meta.url)).replace(/\\/g, "/");
mkdirSync(GEN, { recursive: true });
const from = fileURLToPath(new URL("../corpus.tsx", import.meta.url));
const source = readFileSync(from, "utf8");
const out: any = { wrong: [], same: 0, threw: 0, cases: cases.length };
// (a template's text is what a parser leaves of the document's: no NUL)
const same = (html: string) => html.replaceAll("\0", "");
for (const everyFunctionRenders of [true, false]) {
  const t = transform(source, from, RUNTIME, null, null, { nav: true, everyFunctionRenders } as never);
  if (t.error || !t.changed) throw new Error("the corpus was not transformed: " + t.error);
  register(t.nav.templates);
  const file = `${GEN}corpus.navigation-${everyFunctionRenders}.tsx`;
  writeFileSync(file, t.code);
  const mod = (await import(file)) as { cases: Case[]; resetCache: () => void };
  const draw = async (c: Case, reset: () => void) => {
    reset();
    try {
      return (await collect(renderToHtml(c.el(), { onError: () => "d" }))).html;
    } catch (error) {
      return "THROW " + (error as Error).message;
    }
  };
  for (const [i, c] of cases.entries()) {
    const as = await draw(c, resetCache);
    const drawn = await draw(mod.cases[i]!, mod.resetCache);
    if (as.startsWith("THROW")) out.threw++;
    if (same(as) === same(drawn)) out.same++;
    else out.wrong.push([c.name, as.slice(0, 900), drawn.slice(0, 900)]);
  }
}
report({ ...out, ...drawnFrom });
