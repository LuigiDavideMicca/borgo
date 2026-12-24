// The differential test of the renderer: every case of the corpus through react-dom/server and through
// borgo's renderer, with and without a nonce, byte for byte. A case marked `expect: "fallback"` must be
// handed back (Unsupported), and the wrapper must then give react-dom/server's bytes. A case that streams
// (`async`) is the same pieces in another framing: there the browser spec compares the DOM instead
// (e2e/ssr-string-hydrate.e2e.ts). Then the same corpus as the static-segment transform rewrites it.
import { expect, test } from "bun:test";
import { program } from "./run";

test("every case of the corpus is react-dom/server's bytes, or is handed back to it; the transformed corpus too", async () => {
  const r = await program("diff");
  expect(r.wrong).toEqual([]);
  expect(r.cases).toBe(52);
  expect(r.expectedFallbacks).toBe(8);
  // 52 cases x {no nonce, nonce}
  expect(r.tally).toEqual({ identical: 78, fallback: 16, stream: 10 });
  expect(r.denied).toBe(16);
  // fallbacks in a sibling module: the renderer never loads them, react-dom/server still writes its own HTML
  expect(r.lazy.wrong).toEqual([]);
  expect(r.lazy.loadedByRenderer).toBe(0);
  expect(r.lazy.cold).toBe(true);
  expect(r.lazy.same).toBeGreaterThan(35);
  expect(r.lazy.reactDom).toBeGreaterThan(35);
}, 260_000);
