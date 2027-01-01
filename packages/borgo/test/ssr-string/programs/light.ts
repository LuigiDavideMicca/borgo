// Program of boot.test.ts: what a boot loads. Making the page renderer, and installing the transform over a
// warm cache, must load neither the renderer nor the parser; the first render does, behind the page it answers.
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { createStringSsr } from "../../../src/ssr-string/index";

const loaded = () => Object.keys(require.cache).filter((k) => /ssr-string[\\/](engine|transform)\.js$/.test(k) || /oxc-parser/.test(k)).length;
const ssr = createStringSsr(React, ReactDOM, renderToReadableStream as never, { log: () => {} });
const made = loaded();
const html = await new Response(await ssr(React.createElement("p", null, "x"), { onError: () => {} })).text();
const afterFirstRender = loaded();
await ssr.state();
console.log("RESULT " + JSON.stringify({ made, afterFirstRender, afterBoot: loaded(), html }));
