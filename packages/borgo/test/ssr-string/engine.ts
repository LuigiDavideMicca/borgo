// The renderer as the tests use it: one engine over this workspace's react, the transform over that engine.
import * as React from "react";
import * as ReactDOM from "react-dom";
import { fileURLToPath } from "node:url";
// @ts-ignore javascript
import { createEngine } from "../../src/ssr-string/engine.js";
// @ts-ignore javascript
import { RC_FN, RX_FN } from "../../src/ssr-string/instructions.generated.js";
// @ts-ignore javascript
import { createTransform } from "../../src/ssr-string/transform.js";

export const engine: any = createEngine(React, ReactDOM, RC_FN, RX_FN);
export const renderToHtml: (element: unknown, options?: any) => any = engine.renderToHtml;
export const Unsupported: new (...a: any[]) => Error & { reason: string } = engine.Unsupported;
export const escapeHtml: (s: string) => string = engine.escapeHtml;
export const setNativeEscape: (on: boolean) => void = engine.useNativeEscape;
export const transform: (source: string, filename: string, runtime?: string, lazy?: string | null, compact?: null, opts?: { everyFunctionRenders?: boolean } | null) => any = createTransform(React, engine);
// The corpus is written as `C("name", () => <jsx />)`: arrows handed to a function, which the transform rightly
// refuses to take for components. To hold the BYTES of what it compiles to react-dom/server's on those cases, the
// corpus is also transformed with every function taken for one - a mode of the tests, not of borgo
export const transformAll = (source: string, filename: string, runtime?: string, lazy: string | null = null) => transform(source, filename, runtime, lazy, null, { everyFunctionRenders: true });
export const RUNTIME = fileURLToPath(new URL("../../src/ssr-string/static-runtime.js", import.meta.url)).replace(/\\/g, "/");
// where a test writes the modules it generates: inside the package, so that "react" resolves from them
export const GEN = fileURLToPath(new URL("./.gen/", import.meta.url));
// BORGO_SSR_FULL=1: the fuzzers at the counts the scheduled job runs them at
export const FULL = process.env.BORGO_SSR_FULL === "1";
export async function collect(r: any): Promise<{ html: string; sync: boolean }> {
  if (typeof r === "string") return { html: r, sync: true };
  const { shell, rest } = await r;
  let html = shell;
  for await (const c of rest) html += c;
  return { html, sync: false };
}
// the last line a program prints: what its test file reads
export function report(result: unknown): never {
  console.log("RESULT " + JSON.stringify(result));
  process.exit(0);
}
