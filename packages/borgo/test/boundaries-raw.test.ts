import { expect, test } from "bun:test";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { boundaryLayers, referenceTable, type BoundaryRecord } from "../src/boundaries";
import { reactBoundaries } from "../src/boundaries-react";
// @ts-expect-error a plain js module
import { createEngine } from "../src/ssr-string/engine.js";
// @ts-expect-error a plain js module
import { RC_FN, RX_FN } from "../src/ssr-string/instructions.generated.js";

// RAW HTML IS WRITTEN IN THE DOCUMENT AS THE APP GAVE IT, whatever it holds - an element left open, an end tag
// too many, tags that cross: a reader without scripts, and a crawler, has it (security review, note 52, N-4). For
// a while raw HTML judged "not whole" left the server in an attribute and was set by a script; these are the
// strings that review found absent from the markup. Nothing judges raw HTML any more, and no script sets it.
const h = React.createElement;
const Shell = ({ children }: { children?: React.ReactNode }) => h("section", { "data-shell": "" }, children);
const refs = referenceTable([Shell]);
const engine = createEngine(React, ReactDOM, RC_FN, RX_FN);
const RAW = ["<b>bold", "<br></br>", '<a href="x">', "<svg><circle r=1></svg>", "<b><i>x</b></i>", "</div>", "<!-- note", "<textarea>a"];
const page = (raw: string) => () => h("main", null, h(Shell, null, h("div", { className: "in", dangerouslySetInnerHTML: { __html: raw } })), h("div", { className: "out", dangerouslySetInnerHTML: { __html: raw } }));
const check = (html: string, raw: string) => {
  expect(html).toContain(`<div class="in">${raw}</div>`);
  expect(html).toContain(`<div class="out">${raw}</div>`);
  expect(html).not.toContain("data-borgo-raw");
  // (the only scripts a page with boundaries has are its records and its entry: none is written by the renderers)
  expect(html).not.toContain("<script");
};

for (const raw of RAW) {
  test(`raw HTML ${JSON.stringify(raw)} is in the document as given, without a script: borgo's renderer`, () => {
    const records: (string | BoundaryRecord | 0)[] = [];
    const html = engine.renderToHtml(page(raw)(), { onError(e: unknown) { throw e; }, noClient: true, layers: { plain: true, ...boundaryLayers(refs, records, {}, { React }) } });
    check(html as string, raw);
  });
  test(`raw HTML ${JSON.stringify(raw)} is in the document as given, without a script: react-dom/server`, async () => {
    const records: (string | BoundaryRecord | 0)[] = [];
    const apart = async (part: unknown, identifierPrefix: string) => {
      const stream = await renderToReadableStream(part as React.ReactNode, { identifierPrefix });
      await stream.allReady;
      return new Response(stream).text();
    };
    const made = reactBoundaries(React as never, page(raw)(), boundaryLayers(refs, records, {}, { React }) as never, records, apart);
    const stream = await renderToReadableStream(made.element as React.ReactNode, { identifierPrefix: "b" });
    await stream.allReady;
    check(await new Response(made.body(stream)).text(), raw);
  });
}
