// Program of navigation-writer.test.ts: every case of the renderer's corpus and of navigation-cases.tsx as an answer of a navigation, read by the
// reference reader, beside its document read by an HTML parser. As written, and compiled (with templates).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { registerTemplates } from "../../../src/navigation-writer";
import { domOf, domOfAnswer, sameIds } from "../../navigation-dom";
import { Refusal } from "../../navigation-format";
import { answerOf, byNumber, layersOf, read } from "../../navigation-writer";
import { collect, GEN, renderToHtml, report, RUNTIME, transform } from "../engine";
(globalThis as any).__DELAY_SCALE = 0.5;

mkdirSync(GEN, { recursive: true });
type Case = { name: string; el: () => unknown };
type Module = { cases: Case[]; resetCache: () => void; values?: unknown[] };
const out: any = { wrong: [], cases: 0, same: 0, loads: {}, documents: {}, why: {}, again: [], templates: 0, lists: 0, late: 0, errors: 0 };
const draw = async (how: string, c: Case, { resetCache: reset, values: all }: Module) => {
  // (a table of its own: what one answer finds out of a page's components, the next of the same page knows)
  const values = all && [...all];
  reset();
  let html: string | null = null;
  let why = "";
  try {
    html = (await collect(renderToHtml(c.el(), { onError: () => "d", ...(values ? { layers: layersOf(values) } : {}) }))).html;
  } catch (error) {
    why = (error as Error).message;
  }
  reset();
  let got = await answerOf(c.el(), { values });
  try {
    let drawn = read(got.text);
    // (a guard met when the page's line had gone: the document this once, and the next answer knows)
    if ("load" in drawn && drawn.load === "error" && got.pieces.length > 1) {
      out.again.push(c.name);
      reset();
      got = await answerOf(c.el(), { values });
      drawn = read(got.text);
    }
    if ("load" in drawn) {
      // (a page with a document of its own and no answer: said apart, and the test names each)
      const which = html === null ? out.loads : out.documents;
      if ((which[c.name] ??= drawn.load) !== drawn.load) out.wrong.push([how, c.name, "another word", drawn.load]);
      if (html !== null) out.why[c.name] = String((got.errors[0] as Error)?.stack ?? got.errors[0]).slice(0, 600);
      return;
    }
    if ("go" in drawn) throw new Error("go");
    if (html === null) return void out.wrong.push([how, c.name, "the document threw: " + why]);
    const a = sameIds(await domOfAnswer(drawn, byNumber(values ?? []), React, async (el, n) => (await collect(renderToHtml(el, { identifierPrefix: "c" + n, onError: () => "d" }))).html));
    const b = sameIds(domOf(html.toWellFormed()));
    if (a !== b) return void out.wrong.push([how, c.name, a.slice(0, 700), b.slice(0, 700), got.text.slice(got.text.indexOf("\n") + 1).slice(0, 900)]);
    out.same++;
    out.templates += got.text.split('["t","').length - 1;
    out.lists += got.text.split('["l","').length - 1;
    out.late += got.text.split('\n["w","').length - 1;
    out.errors += got.text.split('\n["x","').length - 1;
  } catch (error) {
    out.wrong.push([how, c.name, error instanceof Refusal ? "refused: " + error.code : String((error as Error).stack).slice(0, 500), got.text.slice(got.text.indexOf("\n") + 1).slice(0, 900)]);
  }
};
for (const name of ["corpus", "navigation-cases"]) {
const from = fileURLToPath(new URL(`../${name}.tsx`, import.meta.url));
const source = readFileSync(from, "utf8");
const written = (await import(from)) as Module;
out.cases += written.cases.length;
for (const c of written.cases) await draw("as written", c, written);
for (const everyFunctionRenders of [true, false]) {
  const t = transform(source, from, RUNTIME, null, null, { nav: true, everyFunctionRenders } as never);
  if (t.error || !t.changed) throw new Error("the corpus was not transformed: " + t.error);
  registerTemplates(t.nav.templates);
  const file = `${GEN}${name}.writer-${everyFunctionRenders}.tsx`;
  // (the modules it is written beside are a folder nearer)
  writeFileSync(file, t.code.replaceAll('"../../src/', '"../../../src/').replaceAll('"./navigation-components"', '"../navigation-components"'));
  const mod = (await import(file)) as Module;
  for (const c of mod.cases) await draw(everyFunctionRenders ? "every function" : "compiled", c, mod);
}
}
report(out);
