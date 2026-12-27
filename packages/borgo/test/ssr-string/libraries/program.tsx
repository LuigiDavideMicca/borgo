// Program of ../libraries.test.ts: real libraries through react-dom/server and through borgo's renderer,
// with the react installed in THIS folder (the renderer is given its react, it imports none).
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
// @ts-ignore javascript
import { createEngine } from "../../../src/ssr-string/engine.js";
import { extractInstructions } from "../../../scripts/extract-ssr-instructions";
import { cases } from "./corpus";

const x = extractInstructions(import.meta.dir);
const engine = createEngine(React, ReactDOM, x.RC_FN, x.RX_FN);
const results: { name: string; outcome: string }[] = [];
for (const c of cases) {
  const theirs = await new Response(await renderToReadableStream(c.el() as never, { onError: () => {} })).text();
  try {
    const r = engine.renderToHtml(c.el(), { onError: () => {} });
    let ours = "";
    if (typeof r === "string") ours = r;
    else {
      const { shell, rest } = await r;
      ours = shell;
      for await (const chunk of rest) ours += chunk;
    }
    results.push({ name: c.name, outcome: ours === theirs ? "identical" : "DIFFERENT" });
  } catch (e: any) {
    results.push({ name: c.name, outcome: e instanceof engine.Unsupported ? "handed back: " + e.reason : "THREW " + String(e?.message ?? e) });
  }
}
console.log("RESULT " + JSON.stringify({ react: React.version, shape: engine.internalsShapeOk(), results }));
process.exit(0);
