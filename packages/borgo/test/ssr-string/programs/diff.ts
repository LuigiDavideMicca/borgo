// Program of engine-diff.test.ts, run with NODE_ENV=production (see ../run.ts for why it is a process of its own).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { createStringSsr } from "../../../src/ssr-string/index";
import { cases, resetCache, type Case } from "../corpus";
import { collect, GEN, renderToHtml, report, RUNTIME, transform, transformAll, Unsupported } from "../engine";
(globalThis as any).__DELAY_SCALE = 0.05;
type Mod = { cases: Case[]; resetCache: () => void };
let transformed: Mod;
let lazy: Mod;
let strict: Mod;
let share: unknown;
// (the stacks React's development build writes are of whoever called the component: engine-dev.test.ts)
const still = (html: string) => html.replace(/ data-c?stck="[^"]*"/g, "").replace(/(,"Switched to (?:[^"\\]|\\.)*")(?:,"(?:[^"\\]|\\.)*")+\)<\/script>/g, "$1)</script>");
const fizz = async (el: unknown, opts: any) => still(await new Response(await renderToReadableStream(el as never, opts)).text());
const ours = async (el: unknown, opts: any) => {
  const { html, sync } = await collect(renderToHtml(el, opts));
  return { html: still(html), sync };
};
const shellOf = (html: string) => html.split('<div hidden id="S:')[0];
const firstDiff = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `at ${i}: react-dom[${JSON.stringify(a.slice(Math.max(0, i - 40), i + 80))}] ours[${JSON.stringify(b.slice(Math.max(0, i - 40), i + 80))}]`;
};

{
  mkdirSync(GEN, { recursive: true });
  const from = fileURLToPath(new URL("../corpus.tsx", import.meta.url));
  const source = readFileSync(from, "utf8");
  const t = transformAll(source, from, RUNTIME);
  if (t.error || !t.changed) throw new Error("the corpus was not transformed: " + t.error);
  writeFileSync(GEN + "corpus.transformed.tsx", t.code);
  // and as borgo transforms it: only what a known component returns
  const st = transform(source, from, RUNTIME);
  if (st.error) throw new Error("the corpus was not transformed: " + st.error);
  writeFileSync(GEN + "corpus.strict.tsx", st.code);
  strict = await import(GEN + "corpus.strict.tsx");
  share = { all: t.stats, strict: st.stats };
  const l = transformAll(source, from, RUNTIME, "./corpus.lazy.fallback.jsx");
  writeFileSync(GEN + "corpus.lazy.tsx", l.code);
  writeFileSync(GEN + "corpus.lazy.fallback.jsx", l.fallbackCode);
  transformed = await import(GEN + "corpus.transformed.tsx");
  lazy = await import(GEN + "corpus.lazy.tsx");
}

const out: any = { cases: cases.length, expectedFallbacks: cases.filter((c) => c.expect === "fallback").length };
{
  const tally = { identical: 0, fallback: 0, stream: 0 };
  const wrong: string[] = [];
  const ssr = createStringSsr(React, ReactDOM, renderToReadableStream as never, { log: () => {} });
  await ssr.state();
  for (const c of cases) {
    for (const nonce of [undefined, "n0nce"]) {
      const errsF: string[] = [];
      const errsO: string[] = [];
      const errsT: string[] = [];
      const mk = (errs: string[]) => ({
        nonce,
        onError: (e: any) => {
          errs.push(String(e?.message));
          return "dg:" + String(e?.message).slice(0, 12);
        },
      });
      const label = c.name + (nonce ? " (nonce)" : "");
      let f = "";
      let o: { html: string; sync: boolean } | null = null;
      let fErr: any = null;
      let oErr: any = null;
      resetCache();
      try {
        f = await fizz(c.el(), mk(errsF));
      } catch (e) {
        fErr = e;
      }
      resetCache();
      try {
        o = await ours(c.el(), mk(errsO));
      } catch (e) {
        oErr = e;
      }
      if (oErr instanceof Unsupported) {
        if (c.expect === "fallback") tally.fallback++;
        else wrong.push(`${label}: handed back without being expected to (${oErr.reason})`);
      } else if (c.expect === "fallback") wrong.push(`${label}: expected to be handed back, was rendered`);
      else if (oErr || fErr) {
        if (!(oErr && fErr && String(oErr.message) === String(fErr.message))) wrong.push(`${label}: react-dom ${fErr?.message} ours ${oErr?.message}`);
      } else if (o!.html === f) {
        if (errsF.join("|") !== errsO.join("|")) wrong.push(`${label}: onError calls differ: ${JSON.stringify(errsF)} / ${JSON.stringify(errsO)}`);
        else tally.identical++;
      } else if (c.async) tally.stream++;
      else wrong.push(`${label}: ${firstDiff(f, o!.html)}`);

      // the same module as the transform writes it, rendered by the renderer, against react-dom on the original
      const ct = transformed.cases.find((x) => x.name === c.name)!;
      try {
        transformed.resetCache();
        if (c.expect === "fallback") {
          // through the wrapper: react-dom/server must be able to render the transformed tree
          if (!fErr) {
            const t = still(await new Response(await ssr(ct.el(), mk(errsT), "t:" + label)).text());
            if (t !== f) wrong.push(`${label}: the fallback of the transformed tree differs from react-dom/server`);
          }
        } else {
          const t = await ours(ct.el(), mk(errsT));
          // a case that streams: the boundaries complete in the order their promises settle, which two runs
          // need not share. The shell is the same bytes; the rest is compared in the browser
          if (t.html !== f && !(c.async && o && shellOf(t.html) === shellOf(o.html))) wrong.push(`${label} (transformed): ${firstDiff(f, t.html)}`);
        }
      } catch (e: any) {
        wrong.push(`${label} (transformed): threw ${String(e?.message ?? e)}`);
      }
      if (c.expect !== "fallback" && !fErr) {
        try {
          strict.resetCache();
          const t = await ours(strict.cases.find((x) => x.name === c.name)!.el(), mk([]));
          if (t.html !== f && !(c.async && o && shellOf(t.html) === shellOf(o.html))) wrong.push(`${label} (transformed as borgo does): ${firstDiff(f, t.html)}`);
        } catch (e: any) {
          wrong.push(`${label} (transformed as borgo does): threw ${String(e?.message ?? e)}`);
        }
      }
    }
  }
  out.wrong = wrong;
  out.tally = tally;
  out.share = share;
  // each route the wrapper handed back is denied after its first refusal
  out.denied = Object.keys((await ssr.state()).denied).length;
}

// fallbacks in a sibling module: never loaded by the renderer, and react-dom/server still gets its own HTML
{
  // @ts-ignore javascript
  const { loadFallbacks, fallbackState } = await import("../../../src/ssr-string/static-runtime.js");
  const silent = { onError: () => "d" };
  const fizzReady = async (el: unknown) => {
    const s = await renderToReadableStream(el as never, silent as never);
    await s.allReady;
    return new Response(s).text();
  };
  const wrong: string[] = [];
  let same = 0;
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!;
    const l = lazy.cases[i]!;
    if (c.expect === "fallback" || c.serverError) continue;
    resetCache();
    lazy.resetCache();
    const a = (await ours(c.el(), silent)).html;
    const b = (await ours(l.el(), silent)).html;
    if (a === b || c.async) same++;
    else wrong.push(c.name);
  }
  out.lazy = { same, wrong, loadedByRenderer: fallbackState().loaded as number, cold: false, reactDom: 0 };
  // cold: react-dom/server suspends on the import of the sibling module and still writes its own HTML
  const k = cases.findIndex((c) => !c.expect && !c.serverError && !c.async);
  resetCache();
  lazy.resetCache();
  out.lazy.cold = (await fizzReady(lazy.cases[k]!.el())) === (await fizzReady(cases[k]!.el()));
  await loadFallbacks();
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!;
    if (c.serverError || c.async) continue;
    resetCache();
    lazy.resetCache();
    let a = "";
    let b = "";
    try {
      a = await fizzReady(c.el());
    } catch (e) {
      a = "THROW " + e;
    }
    try {
      b = await fizzReady(lazy.cases[i]!.el());
    } catch (e) {
      b = "THROW " + e;
    }
    if (a !== b) wrong.push("react-dom on " + c.name);
    else out.lazy.reactDom++;
  }
}
report(out);
