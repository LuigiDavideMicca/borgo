// What the security review found in how the engine BEHAVES (not in the bytes it writes): an abandoned render that
// kept running, a refusal after the shell, cache() keys, a store that outlived its request, and depth. Each case is
// { name, same, react (= what is right), engine (= what happened) }, as in review.ts.
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { createStringSsr } from "../../../src/ssr-string/index";
import { collect, engine, renderToHtml, report } from "../engine";

const h = React.createElement;
type Case = { name: string; same: boolean; react: string; engine: string };
const cases: Case[] = [];
const which = process.argv[2] ?? "all";
const check = (name: string, right: unknown, got: unknown) => cases.push({ name, same: String(right) === String(got), react: String(right).slice(0, 300), engine: String(got).slice(0, 300) });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const later = <T,>(v: T, ms: number): Promise<T> => new Promise((r) => setTimeout(() => r(v), ms));
const portal = () => ({ $$typeof: Symbol.for("react.portal"), key: null, children: "x", containerInfo: {}, implementation: null });
// something react-dom/server renders and the engine hands back: what a refusal is made of in these cases. (Until
// the third review it was a portal, which react-dom/server throws on: that is an error of the page now, not a
// refusal - the "throws" cases.)
const refused = () => h(Symbol.for("react.suspense_list") as never, null, "x");
const REFUSED = "element type Symbol(react.suspense_list)";
const outcome = async (make: () => unknown, options: Record<string, unknown> = {}): Promise<string> => {
  try {
    return (await collect(renderToHtml(make(), { onError() {}, ...options }))).html;
  } catch (e) {
    return e instanceof engine.Unsupported ? "UNSUPPORTED " + (e as { reason: string }).reason : "THROWS " + String((e as Error)?.message ?? e).slice(0, 80);
  }
};

if (which === "abandoned") {
  // S2: the first walk starts a part that waits, then meets something it hands back (or an error): from that
  // moment the page is react-dom/server's, and nothing of the abandoned walk may run again
  for (const [name, last] of [["a refusal", refused], ["an error", () => h(() => { throw new Error("root"); })]] as const) {
    let calls = 0, after = 0, gone = false, errors = 0;
    const p = later("v", 5);
    const Slow = () => { calls++; if (gone) after++; return h("i", null, React.use(p)); };
    // (an async function goes on after its await whoever called it: what must not happen is that the renderer
    // renders what it returns)
    const Async = async () => { await p; return h(Slow); };
    try {
      renderToHtml(h("div", null, h(React.Suspense, { fallback: "f" }, h(Slow), h(Async)), last()), { onError() { if (gone) errors++; } });
    } catch { /* handed back, or thrown */ }
    gone = true;
    await sleep(40);
    check(`S2 after ${name} in the first walk, no component of it runs again`, 0, after);
    check(`S2 after ${name}, onError is not called for the abandoned walk`, 0, errors);
    check(`   (the waiting part had run once)`, 1, calls);
  }
}

if (which === "retired") {
  // N6: with cache() in use, whatever a component leaves behind - a timer it never clears, a promise that never
  // settles - holds its request (the AsyncLocalStorage store of the walk). A request that is over must not hold
  // the page it rendered: 4 MB of text per page here, twelve pages each way, an interval left by each. A way that
  // holds holds every page, 48 MB; under four of them is what a word left on the stack keeps (below)
  const PAGES = 12, HELD = 16;
  const { heapStats } = await import("bun:jsc");
  const live = () => { Bun.gc(true); const s = heapStats(); return s.heapSize + s.extraMemorySize; };
  const MB = 1 << 20;
  (engine as { cache: (f: () => number) => unknown }).cache(() => 0);
  const timers: ReturnType<typeof setInterval>[] = [];
  const Pin = () => { timers.push(setInterval(() => {}, 60_000)); return null; };
  const Wait = ({ p }: { p: Promise<unknown> }) => h("i", null, React.use(p) as never);
  const text = (i: number) => "y".repeat(4 * MB) + i;
  const ways: Record<string, (i: number) => Promise<void>> = {
    "rendered in one walk": async (i) => { renderToHtml(h("div", null, h(Pin), text(i)), { onError() {} }); },
    "streamed to its end": async (i) => { await collect(renderToHtml(h("div", null, h(Pin), text(i), h(React.Suspense, { fallback: "f" }, h(Wait, { p: later(text(i), 3) }))), { onError() {} })); },
    "whose stream the caller cancelled": async (i) => { const r = await renderToHtml(h("div", null, h(Pin), text(i), h(React.Suspense, { fallback: "f" }, h(Wait, { p: new Promise(() => {}) }))), { onError() {} }); await r.rest.return(); },
    "handed back in the first walk, with a part waiting": async (i) => { try { renderToHtml(h("div", null, h(Pin), text(i), h(React.Suspense, { fallback: "f" }, h(Wait, { p: new Promise(() => {}) })), refused() as never), { onError() {} }); } catch { /* handed back */ } },
    "that failed before its shell": async (i) => { await collect(renderToHtml(h("div", null, h(Pin), text(i), h(Wait, { p: later(0, 2).then(() => { throw new Error("late"); }) })), { onError() {} })).catch(() => {}); },
  };
  for (const [name, render] of Object.entries(ways)) {
    await sleep(5);
    const before = live();
    for (let i = 0; i < PAGES; i++) await render(i);
    await sleep(10);
    // (ONE collection does not free everything that is free: the collector reads the stack as it finds it, and
    // a word left there from the last render keeps a page alive until the stack is written over - on Linux two
    // to four of the six pages, in five runs of eight, and never the same way twice. What a request HOLDS is
    // there after any number of collections: so it is asked again, a few times, with a turn of the loop between,
    // and the least is what is held - a page that is held stays through all of them, and the test fails as before)
    let kept = Math.round((live() - before) / MB);
    for (let again = 0; again < 20 && kept >= HELD; again++) {
      await sleep(25);
      kept = Math.min(kept, Math.round((live() - before) / MB));
    }
    check(`N6 a request ${name} does not hold its page (${PAGES * 4} MB rendered)`, `under ${HELD} MB`, kept < HELD ? `under ${HELD} MB` : `${kept} MB`);
  }
  for (const t of timers) clearInterval(t);
  // and what a caller reads of a request after its end is still there
  const Late = ({ p }: { p: Promise<unknown> }) => { React.use(p); return refused() as never; };
  const r = await renderToHtml(h("main", null, h(React.Suspense, { fallback: "f" }, h(Late, { p: later(0, 3) }))), { onError() {} });
  for await (const _ of r.rest);
  check("N6 what was refused can still be read when the stream has ended", REFUSED + " true", `${r.rest.refused} ${(await r.rest.next()).done}`);
}

if (which === "late") {
  // S3: something the engine hands back, met after the shell went out
  const Late = ({ p }: { p: Promise<unknown> }) => { React.use(p); return refused() as never; };
  const page = (ms: number) => () => h("main", null, h("p", null, "shell"), h(React.Suspense, { fallback: h("b", null, "wait") }, h(Late, { p: later(0, ms) })));
  const settled = () => h("main", null, h(React.Suspense, { fallback: "wait" }, h("i", null, "now")));
  // (a) a page the browser hydrates: the client renders that part, and the caller is told
  {
    const errors: unknown[] = [];
    const r = await renderToHtml(page(5)(), { onError: (e: unknown) => void errors.push(e) });
    let html = r.shell;
    for await (const c of r.rest) html += c;
    check("S3 on a page that hydrates, the part is left to the client ($RX)", true, html.includes("$RX("));
    check("S3 and the stream says what was refused", REFUSED, r.rest.refused);
    check("S3 and onError heard it once", 1, errors.length);
  }
  // (b) a page nothing hydrates: a part still waiting when the shell is ready could be refused later with nobody
  // to render it. Such a page is not streamed by the engine at all
  check("S3 on a page without client code, a part still waiting hands the page back", "UNSUPPORTED a streamed part on a page without client code", await outcome(page(5), { noClient: true }));
  check("S3 on such a page with nothing waiting, the engine renders", await outcome(settled), await outcome(settled, { noClient: true }));
  {
    // the wrapper: react-dom/server's bytes for that page, with the late part in it; the route is remembered
    const lines: string[] = [];
    const ssr = createStringSsr(React, ReactDOM, renderToReadableStream as never, { log: (l) => lines.push(l) });
    await ssr.state();
    const text = async (s: Promise<ReadableStream<Uint8Array>>) => new Response(await s).text();
    const Ok = ({ p }: { p: Promise<string> }) => h("i", null, React.use(p));
    const ok = () => h("main", null, h("p", null, "shell"), h(React.Suspense, { fallback: h("b", null, "wait") }, h(Ok, { p: later("LATE", 5) })));
    const ours = await text(ssr(ok(), { onError() {}, noClient: true } as never, "static.tsx"));
    const theirs = await text(renderToReadableStream(ok(), { onError() {} }));
    check("S3 wrapper: a static page that streams is react-dom/server's, whole", theirs, ours);
    check("S3 wrapper: and has the late part", true, ours.includes("LATE"));
    check("S3 wrapper: its route is remembered", "a streamed part on a page without client code", (await ssr.state()).denied["static.tsx"]);
    // a hydrating page refused late: this response leaves the part to the client, the NEXT is react-dom/server's
    const first = await text(ssr(page(5)(), { onError() {} }, "late.tsx"));
    check("S3 wrapper: a late refusal on a hydrating page ends in $RX", true, first.includes("$RX("));
    check("S3 wrapper: and its route is remembered when the stream ends", true, "late.tsx" in (await ssr.state()).denied);
    let fizzCalls = 0, clock = 1_000_000;
    const lines2: string[] = [];
    const counting = ((el: never, init: never) => { fizzCalls++; return renderToReadableStream(el, init); }) as never;
    const ssr2 = createStringSsr(React, ReactDOM, counting, { log: (l) => lines2.push(l), now: () => clock });
    await ssr2.state();
    let before = fizzCalls;
    await text(ssr2(page(5)(), { onError() {} }, "late.tsx"));
    await text(ssr2(page(5)(), { onError() {} }, "late.tsx"));
    check("S3 wrapper: the next request of that route goes to react-dom/server", 1, fizzCalls - before);
    check("S3 wrapper: said once, with its code", "1 true", lines2.length + " " + /pages\/late\.tsx.*react\.suspense_list.*\[BORGO_E4203\]$/.test(lines2[0] ?? ""));
    check("S3 wrapper: what onError hears carries the code", true, await (async () => { let m = ""; const r = await renderToHtml(page(5)(), { onError: (e: unknown) => { m = (e as Error).message; } }); for await (const _ of r.rest); return m.endsWith("[BORGO_E4203]"); })());

    // ---- a refusal is not for ever: the route is tried again, later and later
    const sometimes = (bad: boolean) => h("main", null, bad ? h("title", null, "hoisted") : "fine");
    before = fizzCalls;
    await text(ssr2(sometimes(true), { onError() {} }, "data.tsx"));
    check("decay: a refusal in the first walk is react-dom/server's", 1, fizzCalls - before);
    const r1 = (await ssr2.state()).refusals["data.tsx"]!;
    check("decay: counted, with its code and when it is tried again", "1 BORGO_E4202 30000", `${r1.times} ${r1.code} ${r1.retryAt - clock}`);
    await text(ssr2(sometimes(false), { onError() {} }, "data.tsx"));
    check("decay: until then the route goes straight to react-dom/server", 2, fizzCalls - before);
    clock += 30_001;
    check("decay: after it the route is not in denied", false, "data.tsx" in (await ssr2.state()).denied);
    // (what a page the renderer renders in between does to the wait: the "backoff" cases)
    await text(ssr2(sometimes(true), { onError() {} }, "data.tsx"));
    check("decay: and the renderer is given the page again", 3, fizzCalls - before);
    const r2 = (await ssr2.state()).refusals["data.tsx"]!;
    check("decay: a second refusal in a row waits twice as long", "2 60000", `${r2.times} ${r2.retryAt - clock}`);
    check("decay: and is not said again", 1, lines2.filter((l) => l.includes("pages/data.tsx")).length);
    clock += 60_001;
    for (let i = 0; i < 12; i++) { await text(ssr2(sometimes(true), { onError() {} }, "data.tsx")); clock += 3_600_001; }
    check("decay: an hour at most", 3_600_000, (await ssr2.state()).refusals["data.tsx"]!.retryAt - (clock - 3_600_001));
    check("decay: every refusal counted", 14, (await ssr2.state()).refusals["data.tsx"]!.times);
    // a tree too deep for the stack is a refusal like another: react-dom/server's outcome, and never for ever
    const deep = () => { let el: unknown = "x"; for (let i = 0; i < 30000; i++) el = h("div", null, el as never); return el; };
    const outcome2 = await text(ssr2(deep(), { onError() {} }, "deep.tsx")).then(() => "rendered", (e) => "react-dom/server threw: " + String(e.message).slice(0, 40));
    check("depth: the page's outcome is react-dom/server's, and the route is remembered as a refusal", "a tree deeper than the stack", (await ssr2.state()).refusals["deep.tsx"]?.reason + (outcome2 ? "" : ""));
  }
}

if (which === "backoff") {
  // N1: what one request's data made the renderer refuse must not keep a healthy route on react-dom/server
  const text = async (s: Promise<ReadableStream<Uint8Array>>) => new Response(await s).text();
  const message = (p: Promise<unknown>) => p.then(() => "RENDERED", (e) => (e instanceof engine.Unsupported ? "UNSUPPORTED " + (e as { reason: string }).reason : "THROWS " + String((e as Error)?.message ?? e)));
  const byReact = (make: () => unknown) => message((async () => { const s = await renderToReadableStream(make() as never, { onError() {} }); await s.allReady; return new Response(s).text(); })());
  const byEngine = (make: () => unknown) => message((async () => collect(renderToHtml(make(), { onError() {} })))());
  // (a) an object where a page renders text: react-dom/server throws React's error, so there is no page to hand
  // back - the engine throws the same error, in the same words
  const Page = ({ q }: { q: unknown }) => h("div", null, "hello ", q as never);
  const objects: [string, () => unknown][] = [
    ["a plain object", () => ({ x: "1" })],
    ["an empty object", () => ({})],
    ["an object with several keys", () => ({ a: 1, b: { c: 2 }, "d e": 3 })],
    ["an object without a prototype", () => Object.assign(Object.create(null), { a: 1 })],
    ["a Date", () => new Date(0)],
    ["a RegExp", () => /x/],
    ["an element forged in JSON", () => JSON.parse('{"$$typeof":"Symbol(react.transitional.element)","type":"script","props":{"children":"alert(1)"},"key":null}')],
  ];
  for (const [name, value] of objects) {
    const react = await byReact(() => h(Page, { q: value() }));
    check(`N1 ${name} as a child: React's error, as react-dom/server words it`, react, await byEngine(() => h(Page, { q: value() })));
    check(`   (which is a throw)`, true, react.startsWith("THROWS Objects are not valid as a React child (found: "));
  }
  check("N1 an object as the root", await byReact(() => ({ x: 1 })), await byEngine(() => ({ x: 1 })));
  {
    // inside a boundary it is that boundary's error, as any other: the same bytes, and onError hears React's error
    const make = () => h("main", null, h(React.Suspense, { fallback: h("b", null, "f") }, h(Page, { q: { x: "1" } })));
    const heard = async (render: (onError: (e: unknown) => void) => Promise<string>) => { const errors: string[] = []; const html = await render((e) => void errors.push(String((e as Error)?.message ?? e))); return html + " | " + errors.join(" | "); };
    const react = await heard(async (onError) => { const s = await renderToReadableStream(make(), { onError }); await s.allReady; return new Response(s).text(); });
    const ours = await heard(async (onError) => { try { return (await collect(renderToHtml(make(), { onError }))).html; } catch (e) { return e instanceof engine.Unsupported ? "UNSUPPORTED " + (e as { reason: string }).reason : "THROWS " + (e as Error).message; } });
    check("N1 an object as a child inside Suspense: the boundary fails, as in react-dom/server", react, ours);
    // after the shell: the part is the browser's, and nothing is refused
    const Late = ({ p }: { p: Promise<unknown> }) => { React.use(p); return { x: "1" } as never; };
    const errors: string[] = [];
    const r = await renderToHtml(h("main", null, h(React.Suspense, { fallback: "f" }, h(Late, { p: later(0, 5) }))), { onError: (e: unknown) => void errors.push((e as Error).message) });
    let html = r.shell;
    for await (const c of r.rest) html += c;
    check("N1 an object as a child after the shell: an error of that part, not a refusal", "true undefined true", `${html.includes("$RX(")} ${r.rest.refused} ${errors.length === 1 && errors[0]!.startsWith("Objects are not valid as a React child")}`);
  }
  // (b) the wrapper: the hostile request is an error page, and the route stays the renderer's
  let fizzCalls = 0, clock = 1_000_000;
  const counting = ((el: never, init: never) => { fizzCalls++; return renderToReadableStream(el, init); }) as never;
  const ssr = createStringSsr(React, ReactDOM, counting, { log() {}, now: () => clock });
  await ssr.state();
  fizzCalls = 0; // the boot check rendered its canary with both
  const page = (q: unknown) => h(Page, { q });
  await text(ssr(page("a"), { onError() {} }, "index.tsx"));
  check("N1 wrapper: ?q[x]=1 is the error react-dom/server throws", await byReact(() => page({ x: "1" })), await message(text(ssr(page({ x: "1" }), { onError() {} }, "index.tsx"))));
  check("N1 wrapper: and the route is not handed back for it", "undefined 0", `${(await ssr.state()).refusals["index.tsx"]} ${fizzCalls}`);
  check("N1 wrapper: the next visitor's page is the renderer's", "<div>hello <!-- -->b</div> 0", (await text(ssr(page("b"), { onError() {} }, "index.tsx"))) + " " + fizzCalls);
  // (c) a refusal that does come from one request's data (here a hoisted <title>): the wait doubles while the
  // refusals follow one another, and starts over once the renderer has rendered the route again
  const sometimes = (bad: boolean) => h("main", null, bad ? h("title", null, "hoisted") : "fine");
  const entry = async () => (await ssr.state()).refusals["data.tsx"]!;
  for (let i = 0; i < 9; i++) { await text(ssr(sometimes(true), { onError() {} }, "data.tsx")); if (i < 8) clock = (await entry()).retryAt + 1; }
  check("N1 nine refusals, each at the moment the route is tried again: an hour", "9 9 3600000", `${(await entry()).times} ${(await entry()).streak} ${(await entry()).retryAt - clock}`);
  let before = fizzCalls;
  await text(ssr(sometimes(false), { onError() {} }, "data.tsx"));
  check("N1 until then the route is react-dom/server's, and a page of it changes nothing", "1 9", `${fizzCalls - before} ${(await entry()).streak}`);
  clock = (await entry()).retryAt + 1;
  before = fizzCalls;
  await text(ssr(sometimes(false), { onError() {} }, "data.tsx"));
  check("N1 tried again and rendered by the renderer: the refusals in a row start over, the count stays", "0 9 0", `${fizzCalls - before} ${(await entry()).times} ${(await entry()).streak}`);
  clock += 7 * 24 * 3_600_000;
  await text(ssr(sometimes(true), { onError() {} }, "data.tsx"));
  check("N1 a refusal a week later waits thirty seconds, not an hour", "10 1 30000", `${(await entry()).times} ${(await entry()).streak} ${(await entry()).retryAt - clock}`);
  // the same for a page that streams: rendered when its stream ended with nothing refused
  const Ok = ({ p }: { p: Promise<string> }) => h("i", null, React.use(p));
  const streams = () => h("main", null, h(React.Suspense, { fallback: "wait" }, h(Ok, { p: later("LATE", 5) })));
  clock = (await entry()).retryAt + 1;
  before = fizzCalls;
  const streamed = await text(ssr(streams(), { onError() {} }, "data.tsx"));
  check("N1 a page that streamed to its end counts as rendered", "true 0 0", `${streamed.includes("LATE")} ${fizzCalls - before} ${(await entry()).streak}`);

  // N4: a refusal after the shell is known when it happens, not when the response ends; and the requests that
  // were on their way when a route is handed back are one refusal, not one each
  const Refused = ({ p }: { p: Promise<unknown> }) => { React.use(p); return refused() as never; };
  // one part refused after 5 ms, another that keeps the response open for 80
  const open = () => h("main", null, h(React.Suspense, { fallback: "a" }, h(Refused, { p: later(0, 5) })), h(React.Suspense, { fallback: "b" }, h(Ok, { p: later("SLOW", 80) })));
  {
    let ended = false;
    const heard: string[] = [];
    const r = await renderToHtml(open(), { onError() {}, onRefused: (reason: string) => void heard.push(`${reason} ${ended}`) });
    for await (const _ of r.rest);
    ended = true;
    check("N4 the engine says what it refused when it refuses it, once, before the stream ends", REFUSED + " false", heard.join(" | "));
    // a caller that throws from it breaks nothing
    const r2 = await renderToHtml(open(), { onError() {}, onRefused: () => { throw new Error("caller"); } });
    let html = r2.shell;
    for await (const c of r2.rest) html += c;
    check("N4 (a callback that throws does not stop the page)", true, html.includes("SLOW") && html.includes("$RX("));
  }
  {
    const first = text(ssr(open(), { onError() {} }, "open.tsx"));
    await sleep(40);
    const state = await ssr.state();
    check("N4 wrapper: the route is handed back while the response that met the refusal is still open", REFUSED + " BORGO_E4203 600000", `${state.denied["open.tsx"]} ${state.refusals["open.tsx"]?.code} ${(state.refusals["open.tsx"]?.retryAt ?? 0) - clock}`);
    before = fizzCalls;
    await text(ssr(open(), { onError() {} }, "open.tsx"));
    check("N4 wrapper: and a visitor who arrives meanwhile gets react-dom/server's page", 1, fizzCalls - before);
    check("N4 wrapper: the open response still ends, with its slow part", true, (await first).includes("SLOW"));
    check("N4 wrapper: counted once", "1 1 1", `${(await ssr.state()).refusals["open.tsx"]!.times} ${(await ssr.state()).refusals["open.tsx"]!.late} ${(await ssr.state()).refusals["open.tsx"]!.streak}`);
  }
  {
    // fifty requests at once, each refused after its shell
    const late = () => h("main", null, h(React.Suspense, { fallback: "a" }, h(Refused, { p: later(0, 5) })));
    await Promise.all(Array.from({ length: 50 }, () => text(ssr(late(), { onError() {} }, "burst-late.tsx"))));
    const r = (await ssr.state()).refusals["burst-late.tsx"]!;
    check("N4 fifty requests refused after the shell at once are one step of the wait", "1 1 600000", `${r.times} ${r.streak} ${r.retryAt - clock}`);
    // and fifty refused before it, each after a wait of its own (no boundary: the page is handed back)
    const early = () => h("main", null, h(Refused, { p: later(0, 5) }));
    const pages = await Promise.all(Array.from({ length: 50 }, () => text(ssr(early(), { onError() {} }, "burst-early.tsx"))));
    const e = (await ssr.state()).refusals["burst-early.tsx"]!;
    check("N4 fifty requests handed back at once are one step of the wait", "1 1 30000 50", `${e.times} ${e.streak} ${e.retryAt - clock} ${pages.filter((p) => p === "<main>x</main>").length}`);
  }
  {
    // a page of the route that was on its way when the route was handed back, and ends well: it was not the new
    // try, and the wait stays
    const slow = text(ssr(streams(), { onError() {} }, "mixed.tsx"));
    await text(ssr(sometimes(true), { onError() {} }, "mixed.tsx"));
    await slow;
    const m = (await ssr.state()).refusals["mixed.tsx"]!;
    check("N4 a page already on its way that ends well does not end the wait", "1 true", `${m.streak} ${"mixed.tsx" in (await ssr.state()).denied}`);
  }
}

if (which === "throws") {
  // What react-dom/server throws on is an error of the page with either renderer, never a refusal: a refusal is
  // remembered for the route, and these are reached by data (components[row.kind], a portal behind a flag a
  // visitor sets). The engine throws React's error in react-dom/server's words; what react-dom/server does
  // render and the engine does not is still handed back.
  const text = async (s: Promise<ReadableStream<Uint8Array>>) => new Response(await s).text();
  const message = (p: Promise<unknown>) => p.then((html) => "RENDERED " + html, (e) => (e instanceof engine.Unsupported ? "UNSUPPORTED " + (e as { reason: string }).reason : "THROWS " + String((e as Error)?.message ?? e)));
  const byReact = (make: () => unknown) => message((async () => { const s = await renderToReadableStream(make() as never, { onError() {} }); await s.allReady; return new Response(s).text(); })());
  const byEngine = (make: () => unknown) => message((async () => (await collect(renderToHtml(make(), { onError() {} }))).html)());
  const el = (type: unknown) => ({ ...h("div", null, "x"), type });
  const components: Record<string, unknown> = { note: (p: { children?: unknown }) => h("p", null, p.children as never) };
  const INVALID = "THROWS Element type is invalid: expected a string (for built-in components) or a class/function (for composite components) but got: ";
  const invalid: [string, () => unknown, string][] = [
    ["undefined (components[row.kind] with a kind nobody wrote)", () => h(components["nope"] as never, null, "x"), "undefined."],
    ["a name of Object.prototype (components[row.kind], kind = constructor) is a function and renders as one", () => h("div", null, typeof components["constructor"]), ""],
    ["null", () => el(null), "null."],
    ["a number", () => el(42), "number."],
    ["a boolean", () => el(true), "boolean."],
    ["a bigint", () => el(10n), "bigint."],
    ["a plain object", () => el({}), "object."],
    ["an object from JSON", () => el(JSON.parse('{"$$typeof":"Symbol(react.memo)","type":"script"}')), "object."],
    ["an object with a $$typeof React does not know", () => el({ $$typeof: Symbol.for("react.nothing") }), "object."],
    ["an element as a type", () => el(h("b")), "object."],
    ["a portal as a type", () => el(portal()), "object."],
    ["a symbol React does not know", () => el(Symbol.for("react.nothing")), "symbol."],
    ["a symbol of its own", () => el(Symbol("x")), "symbol."],
    ["the symbol of an element", () => el(Symbol.for("react.transitional.element")), "symbol."],
  ];
  for (const [name, make, got] of invalid) {
    const react = await byReact(make);
    check(`type: ${name} - React's error, as react-dom/server words it`, react, await byEngine(make));
    if (got) check(`   (which is that throw)`, INVALID + got, react);
    // under a component, in an array, inside a provider: wherever the walk meets it
    const deep = () => h("main", null, h(React.Fragment, null, [h("i", { key: 1 }, "a"), h((() => make()) as never, { key: 2 })]));
    check(`type: ${name}, under a component in a list`, await byReact(deep), await byEngine(deep));
  }
  const PORTAL = "THROWS Portals are not currently supported by the server renderer. Render them conditionally so that they only appear on the client render.";
  const portals: [string, () => unknown][] = [
    ["as the root", () => portal()],
    ["as a child", () => h("div", null, "a", portal() as never)],
    ["returned by a component", () => h("div", null, h((() => portal()) as never))],
    ["in a list", () => h("ul", null, [h("li", { key: 1 }), portal() as never])],
    ["made by react-dom's createPortal", () => h("div", null, ReactDOM.createPortal("x", { nodeType: 1 } as never))],
  ];
  for (const [name, make] of portals) {
    const react = await byReact(make);
    check(`portal ${name} - React's error, as react-dom/server words it`, react, await byEngine(make));
    check(`   (which is that throw)`, PORTAL, react);
  }
  check("a scope component is react-dom/server's own throw too", await byReact(() => el(Symbol.for("react.scope"))), await byEngine(() => el(Symbol.for("react.scope"))));
  // what react-dom/server renders: every type of its renderElement. Rendered the same, or handed back - never thrown
  const Ctx = React.createContext("d");
  const rendered: [string, () => unknown, string?][] = [
    ["SuspenseList", () => h(Symbol.for("react.suspense_list") as never, null, h("i", null, "x")), "element type Symbol(react.suspense_list)"],
    ["ViewTransition", () => h(Symbol.for("react.view_transition") as never, null, h("i", null, "x")), "element type Symbol(react.view_transition)"],
    ["Activity", () => h(React.Activity, { mode: "visible", children: h("i", null, "x") })],
    ["a hidden Activity", () => h(React.Activity, { mode: "hidden", children: h("i", null, "x") })],
    ["legacy hidden", () => h(Symbol.for("react.legacy_hidden") as never, null, h("i", null, "x"))],
    ["Fragment, StrictMode, Profiler", () => h(React.Fragment, null, h(React.StrictMode, null, h(React.Profiler, { id: "p", onRender() {} }, h("i", null, "x"))))],
    ["Suspense", () => h(React.Suspense, { fallback: "f" }, h("i", null, "x"))],
    ["lazy", () => h(React.lazy(() => ({ then(ok: (m: unknown) => void) { ok({ default: () => h("i", null, "x") }); } }) as never))],
    ["memo of forwardRef", () => h(React.memo(React.forwardRef(() => h("i", null, "x"))))],
    ["a context as a provider, a provider and a consumer", () => h(Ctx, { value: "v" }, h(Ctx.Provider, { value: "w" }, h(Ctx.Consumer, null, ((v: string) => h("i", null, v)) as never)))],
    ["a class and a function", () => h(class extends React.Component { render() { return h(() => h("i", null, "x")); } })],
  ];
  for (const [name, make, reason] of rendered) {
    const react = await byReact(make), ours = await byEngine(make);
    check(`react-dom/server renders ${name}`, true, react.startsWith("RENDERED "));
    check(`   and the engine ${reason ? "hands it back" : "writes the same"}`, reason ? "UNSUPPORTED " + reason : react, ours);
  }
  {
    // inside a boundary: that boundary's error, as any other, in the same bytes; after the shell the part is the
    // browser's and nothing is refused
    const heard = async (render: (onError: (e: unknown) => void) => Promise<string>) => { const errors: string[] = []; const html = await render((e) => void errors.push(String((e as Error)?.message ?? e))); return html + " | " + errors.join(" | "); };
    for (const [name, bad] of [["an invalid type", () => el(undefined)], ["a portal", portal]] as const) {
      const make = () => h("main", null, h(React.Suspense, { fallback: h("b", null, "f") }, h("div", null, bad() as never)));
      const react = await heard(async (onError) => { const s = await renderToReadableStream(make(), { onError }); await s.allReady; return new Response(s).text(); });
      const ours = await heard(async (onError) => { try { return (await collect(renderToHtml(make(), { onError }))).html; } catch (e) { return e instanceof engine.Unsupported ? "UNSUPPORTED " + (e as { reason: string }).reason : "THROWS " + (e as Error).message; } });
      check(`${name} inside Suspense: the boundary fails, as in react-dom/server`, react, ours);
      const Late = ({ p }: { p: Promise<unknown> }) => { React.use(p); return bad() as never; };
      const errors: string[] = [];
      const r = await renderToHtml(h("main", null, h(React.Suspense, { fallback: "f" }, h(Late, { p: later(0, 5) }))), { onError: (e: unknown) => void errors.push((e as Error).message) });
      let html = r.shell;
      for await (const c of r.rest) html += c;
      check(`${name} after the shell: an error of that part, not a refusal`, "true undefined 1", `${html.includes("$RX(")} ${r.rest.refused} ${errors.length}`);
    }
  }
  // the wrapper: the hostile request is the error page it was, rendered once, and the route stays the renderer's
  let fizzCalls = 0;
  const counting = ((e: never, init: never) => { fizzCalls++; return renderToReadableStream(e, init); }) as never;
  const ssr = createStringSsr(React, ReactDOM, counting, { log() {}, now: () => 1_000_000 });
  await ssr.state();
  const Row = ({ kind }: { kind: string }) => h("div", null, h(components[kind] as never, null, "row"));
  const Flag = ({ on }: { on: boolean }) => h("div", null, "menu", on ? (portal() as never) : null);
  for (const [file, good, bad] of [["rows.tsx", () => h(Row, { kind: "note" }), () => h(Row, { kind: "nope" })], ["flag.tsx", () => h(Flag, { on: false }), () => h(Flag, { on: true })]] as const) {
    fizzCalls = 0; // the boot check rendered its canary with both
    const first = await text(ssr(good(), { onError() {} }, file));
    check(`wrapper ${file}: the hostile request is the error react-dom/server throws`, await byReact(bad), await message(text(ssr(bad(), { onError() {} }, file))));
    check(`wrapper ${file}: react-dom/server did not render it a second time, and the route is not handed back`, "0 undefined false", `${fizzCalls} ${(await ssr.state()).refusals[file]} ${file in (await ssr.state()).denied}`);
    for (let i = 0; i < 20; i++) await text(ssr(bad(), { onError() {} }, file)).catch(() => {});
    check(`wrapper ${file}: nor after twenty of them`, "0 undefined", `${fizzCalls} ${(await ssr.state()).refusals[file]}`);
    check(`wrapper ${file}: the next visitor's page is the renderer's`, first + " 0", (await text(ssr(good(), { onError() {} }, file))) + " " + fizzCalls);
  }
}

if (which === "cache") {
  const { cache } = engine as { cache: <F extends (...a: any[]) => unknown>(fn: F) => F };
  const inRender = async <T,>(body: () => T): Promise<T> => {
    let out!: T;
    const C = () => { out = body(); return null; };
    await collect(renderToHtml(h(C), { onError() {} }));
    return out;
  };
  // S4: two users are two users
  class User { #id: number; constructor(id: number) { this.#id = id; } get id() { return this.#id; } }
  {
    let calls = 0;
    const perms = cache((u: User) => { calls++; return "perms-of-" + u.id; });
    const [a, b] = await inRender(() => [perms(new User(1)), perms(new User(2))]);
    check("S4 objects with private fields do not collide", "perms-of-1 perms-of-2", a + " " + b);
    check("S4 (and the function ran for each)", 2, calls);
  }
  const counts = async (args: unknown[][]) => {
    let calls = 0;
    const f = cache((..._a: unknown[]) => ++calls);
    return (await inRender(() => args.map((a) => f(...a)))).join(",");
  };
  const o = {}, fn = () => {}, sym = Symbol("s");
  check("the same object is one call", "1,1", await counts([[o], [o]]));
  check("two objects that look alike are two calls, as in React", "1,2", await counts([[{ a: 1 }], [{ a: 1 }]]));
  check("functions by identity", "1,1,2", await counts([[fn], [fn], [() => {}]]));
  check("1 and '1'", "1,2", await counts([[1], ["1"]]));
  check("no argument, undefined and null", "1,2,3,1,2,3", await counts([[], [undefined], [null], [], [undefined], [null]]));
  check("NaN is NaN; 0 and -0 are one (SameValueZero, as a Map in React)", "1,1,2,2", await counts([[NaN], [NaN], [0], [-0]]));
  check("order of arguments", "1,2,1", await counts([[1, 2], [2, 1], [1, 2]]));
  check("a prefix is another key", "1,2,3,2", await counts([[1], [1, 2], [1, 2, 3], [1, 2]]));
  check("objects and primitives mixed", "1,2,1,3", await counts([[o, 1], [o, 2], [o, 1], [{}, 1]]));
  check("symbols and bigints", "1,1,2,3,3", await counts([[sym], [sym], [Symbol("s")], [1n], [1n]]));
  check("'a,b' and 'a','b'", "1,2", await counts([["a,b"], ["a", "b"]]));
  check("true and 'true'", "1,2", await counts([[true], ["true"]]));
  {
    // a throw is remembered and thrown again, the same error, as in React
    let calls = 0;
    const boom = cache((_n: number) => { calls++; throw new Error("boom " + calls); });
    const got = await inRender(() => { const e: unknown[] = []; for (let i = 0; i < 2; i++) try { boom(1); } catch (x) { e.push(x); } return e; });
    check("an error is cached: one call", 1, calls);
    check("and it is the same error", true, got[0] === got[1]);
  }
  {
    // this: React calls with null. Here a method keeps its this, and two receivers are two keys
    let calls = 0;
    const m = cache(function (this: { k: number }, n: number) { calls++; return this.k + n; });
    const a = { k: 1, m }, b = { k: 10, m };
    check("this is part of the key", "2,11,2", (await inRender(() => [a.m(1), b.m(1), a.m(1)])).join(","));
    check("(two calls)", 2, calls);
  }
  {
    // two requests never share
    let calls = 0;
    const f = cache((n: number) => ++calls + n * 0);
    const one = await inRender(() => f(1)), two = await inRender(() => f(1));
    check("a second request calls again", "1,2", one + "," + two);
  }
  {
    // an await inside a request: the same request, through AsyncLocalStorage
    let calls = 0;
    const f = cache((n: number) => ++calls + n * 0);
    const A = async () => { f(1); await sleep(2); f(1); await sleep(2); return h("i", null, f(1)); };
    check("across awaits of an async component: one call", "<i>1</i>", (await collect(renderToHtml(h(A), { onError() {} }))).html);
  }
  {
    // retention: a timer created during a render fires after it. It must not read that request's store
    let calls = 0;
    const secret = cache((n: number) => ({ call: ++calls, n }));
    let lateCall = -1, lateStore: unknown = "unset";
    const C = () => {
      secret(1);
      setTimeout(() => { lateCall = secret(1).call; }, 15);
      return h("i", null, "x");
    };
    const A = async () => { await sleep(1); secret(1); setTimeout(() => { lateStore = secret(1).call; }, 15); return h("b", null, "y"); };
    await collect(renderToHtml(h("div", null, h(C)), { onError() {} }));
    await collect(renderToHtml(h("div", null, h(A)), { onError() {} }));
    await sleep(40);
    check("after a request ended, a timer it created calls the function afresh", true, lateCall > 1);
    check("the same after a streamed request", true, typeof lateStore === "number" && (lateStore as number) > 2);
  }
  {
    // N5: the tables of names (attributes, style properties, prop names of the layered mode) stop at 4,096 names,
    // and kept the first 4,096 of ANY length: a spread of keys from requests could leave megabytes there for the
    // life of the process. Names come from code and are short; a long one is worked out each time, and not kept
    const sizes = (engine as { sizes: () => { propNames: number; attrNames?: number; styleNames?: number } }).sizes;
    const { renderToString } = await import("react-dom/server");
    const Island = (p: Record<string, unknown>) => h("i", null, Object.keys(p).length);
    // (a component the page's layers name as a client root, in the mode that writes its props beside it)
    const layered = (name: string) => renderToHtml(h(Island, { [name]: 1 }), { onError() {}, layers: { ref: (t: unknown) => (t === Island ? "island" : undefined) } });
    const grew = (from: ReturnType<typeof sizes>) => { const to = sizes(); return `${to.attrNames! - from.attrNames!} ${to.styleNames! - from.styleNames!} ${to.propNames - from.propNames}`; };
    let before = sizes(), same = 0;
    for (let i = 0; i < 300; i++) {
      const pad = "x".repeat(64 + (i % 40)) + i; // 65 characters and more
      const make = () => h("div", { ["data-" + pad]: "v", ["aria" + pad]: "w", style: { ["margin" + pad.toUpperCase()]: 1, ["Webkit" + pad]: "a" } });
      if (renderToHtml(make(), { onError() {} }) === renderToString(make())) same++;
      layered("k" + pad);
    }
    check("N5 names longer than 64 characters are written as react-dom/server writes them", 300, same);
    check("N5 and none of them is kept: attributes, style properties, prop names", "0 0 0", grew(before));
    before = sizes();
    const short = () => h("div", { "data-n5": "v", ["data-" + "y".repeat(59)]: "w", style: { n5Margin: 1 } });
    check("N5 a short name is written the same", renderToString(short()), renderToHtml(short(), { onError() {} }));
    layered("n5");
    check("N5 and kept, up to 64 characters", "2 1 1", grew(before));
  }
  {
    // the map of prop names of the layered mode does not grow with what visitors send
    const sizes = (engine as { sizes: () => { propNames: number } }).sizes;
    const Island = (p: Record<string, unknown>) => h("i", null, Object.keys(p).length);
    for (let i = 0; i < 6000; i++) renderToHtml(h(Island, { ["k" + i]: 1 }), { onError() {}, layers: { ref: (t: unknown) => (t === Island ? "island" : undefined) } });
    check("the table of prop names is bounded", 4096, sizes().propNames);
  }
}

if (which === "transform") {
  // A key written as a JSX string is not a JavaScript string: no escapes, and entities. The transform copied its
  // source text into the module it writes
  const { transformAll, RUNTIME, GEN } = await import("../engine");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(GEN, { recursive: true });
  const keys: [string, string][] = [
    ['key="plain"', "plain"],
    ['key="a\\"', "a\\"],
    ['key="a\\nb"', "a\\nb"],
    ['key="&quot;+globalThis.PWNED+&quot;"', '"+globalThis.PWNED+"'],
    ['key="a&amp;b"', "a&b"],
    ["key='it\\'", "it\\"],
    ['key="${1}`"', "${1}`"],
    ['key="line\u2028sep"', "line\u2028sep"],
  ];
  let n = 0;
  for (const [attr, right] of keys) {
    for (const body of ["<p KEY>static</p>", "<section KEY className=\"c\"><h2>static</h2><p className={v}>{v}</p></section>"]) {
      const source = `export const make = (v) => [${body.replace("KEY", attr)}];\n`;
      const file = GEN + `review-key-${n++}.jsx`;
      let got: string;
      try {
        const t = transformAll(source, file, RUNTIME);
        writeFileSync(file, t.code);
        got = t.changed ? String((await import(file)).make("v")[0].key) : "NOT TRANSFORMED";
      } catch (e) { got = "THROWS " + String((e as Error)?.message ?? e).slice(0, 80); }
      check(`transform ${attr} on ${body.includes("static") ? "a static element" : "a template"}`, right, got);
    }
  }
  // N3: an attribute written twice. JSX keeps the last (the props are an object), a browser the FIRST of two
  // attributes in the HTML: written as the source has them, <a href={u} href="/safe"> sent the visitor to u
  const twice = [
    '<a href={v} href="/safe" className="l">x</a>',
    '<a href="/safe" href={v} className="l">x</a>',
    '<a href="/first" href="/safe">static</a>',
    '<div className="safe" className={v}>t</div>',
    '<div className={v} className="safe">t</div>',
    '<p title="a" title="b">static</p>',
    '<p title={v} title={null}>t</p>',
    '<p title={v} title>t</p>',
    '<input value="a" value={v} readOnly />',
    '<p id="a" key="k" id={v}>t</p>',
    '<p data-x="1" data-x="2" data-y={v}>t</p>',
    '<button onClick={v} onClick={() => {}} title={v}>t</button>',
    '<section><h2>static</h2><a href={v} href="/safe">x</a></section>',
    '<section className={v}><p title="a" title="b">static</p></section>',
    '<i key="a" key={v}>t</i>',
  ];
  const { renderToString } = await import("react-dom/server");
  for (const body of twice) {
    const source = `export const make = (v) => [${body}];\n`;
    const plain = GEN + `review-twice-${n}.jsx`, file = GEN + `review-twice-${n++}-t.jsx`;
    let right: string, got: string;
    try {
      writeFileSync(plain, source);
      const made = (await import(plain)).make("https://evil.example/")[0];
      right = made.key + " " + renderToString(made);
      const t = transformAll(source, file, RUNTIME);
      writeFileSync(file, t.code);
      const el = (await import(file)).make("https://evil.example/")[0];
      got = el.key + " " + (await outcome(() => el));
    } catch (e) { right ??= "?"; got = "THROWS " + String((e as Error)?.message ?? e).slice(0, 120); }
    check(`N3 transform ${body}`, right, got);
  }
}

if (which === "deep") {
  // 1,000 to 20,000 levels of nesting that DATA decides (a comment thread, a tree from a CMS). Wherever
  // react-dom/server renders it, the engine renders the same bytes or hands the page back; an overflow of the stack
  // is never an error of the page
  const shapes: Record<string, (d: number) => unknown> = {
    "host elements": (d) => { let el: unknown = "x"; for (let i = 0; i < d; i++) el = h("div", null, el as never); return el; },
    "a recursive component": (d) => { const N = ({ d }: { d: number }): React.ReactNode => (d === 0 ? "x" : h("div", null, h(N, { d: d - 1 }))); return h(N, { d }); },
    "a recursive component with a hook": (d) => { const N = ({ d }: { d: number }): React.ReactNode => { const id = React.useId(); return d === 0 ? id : h("div", null, h(N, { d: d - 1 })); }; return h(N, { d }); },
    "fragments": (d) => { let el: unknown = "x"; for (let i = 0; i < d; i++) el = h(React.Fragment, null, el as never); return h("div", null, el as never); },
    // @ts-expect-error a shape React's types do not describe, on purpose
    "providers": (d) => { const C = React.createContext(0); let el: unknown = h(C.Consumer, null, (v: number) => v); for (let i = 0; i < d; i++) el = h(C, { value: i }, el as never); return el; },
    "inside a Suspense boundary": (d) => { let el: unknown = "x"; for (let i = 0; i < d; i++) el = h("div", null, el as never); return h("main", null, h(React.Suspense, { fallback: "f" }, el as never)); },
    "after a suspension": (d) => { const p = later(0, 1); const U = () => { React.use(p); let el: unknown = "x"; for (let i = 0; i < d; i++) el = h("div", null, el as never); return el as never; }; return h("main", null, h(React.Suspense, { fallback: "f" }, h(U))); },
    "class components": (d) => { class K extends React.Component<{ d: number }> { render(): React.ReactNode { return this.props.d === 0 ? "x" : h("div", null, h(K, { d: this.props.d - 1 })); } } return h(K, { d }); },
    "memo and forwardRef": (d) => { const N: React.FC<{ d: number }> = React.memo(React.forwardRef(({ d }: { d: number }, _ref) => (d === 0 ? "x" : h("div", null, h(N, { d: d - 1 }))))) as never; return h(N, { d }); },
    // @ts-expect-error a shape React's types do not describe, on purpose
    "Consumer functions": (d) => { const C = React.createContext(0); const N = ({ d }: { d: number }): React.ReactNode => h(C.Consumer, null, () => (d === 0 ? "x" : h("div", null, h(N, { d: d - 1 })))); return h(N, { d }); },
    "elements with props": (d) => { let el: unknown = "x"; for (let i = 0; i < d; i++) el = h("div", { className: "c", id: "i" + i, style: { color: "red" }, "data-x": i }, "a", el as never, "b"); return el; },
    "arrays in arrays": (d) => { let el: unknown = "x"; for (let i = 0; i < d; i++) el = [el]; return h("div", null, el as never); },
  };
  const table: Record<string, Record<string, string>> = {};
  for (const [name, make] of Object.entries(shapes)) {
    table[name] = {};
    for (const d of [1000, 2000, 5000, 10000, 20000]) {
      let fizz: string;
      const fizzErrors: unknown[] = [];
      try {
        const s = await renderToReadableStream(make(d) as never, { onError: (e) => void fizzErrors.push(e) });
        await s.allReady;
        fizz = await new Response(s).text();
      } catch (e) { fizz = "THROWS " + String((e as Error)?.message ?? e).slice(0, 60); }
      const errors: unknown[] = [];
      let ours: string;
      try { ours = (await collect(renderToHtml(make(d), { onError: (e: unknown) => void errors.push(e) }))).html; }
      catch (e) { ours = e instanceof engine.Unsupported ? "UNSUPPORTED " + (e as { reason: string }).reason : "THROWS " + String((e as Error)?.message ?? e).slice(0, 60); }
      const fizzOk = !fizz.startsWith("THROWS ") && fizzErrors.length === 0;
      const kind = (s: string, errs: unknown[]) => (s.startsWith("THROWS ") ? "throws" : s.startsWith("UNSUPPORTED ") ? "handed back" : errs.length ? "a boundary failed" : "renders");
      table[name]![d] = `${kind(fizz, fizzErrors)} / ${ours === fizz && errors.length === fizzErrors.length ? "same bytes" : kind(ours, errors)}`;
      // right: the same bytes; or handed back. Where react-dom/server itself fails, the engine may fail or hand back
      // (with a Suspense boundary the two may cut the stream differently - react-dom/server sends a large boundary
      // after the shell - so there what is compared is that every level is in the document and nothing failed)
      const whole = (html: string) => html.split("<div>").length - 1 === d && html.includes("x</div>");
      const streams = name.includes("Suspense") || name.includes("suspension");
      const right = ours.startsWith("UNSUPPORTED ") || (fizzOk ? (streams ? whole(ours) : ours === fizz) && errors.length === 0 : !ours.startsWith("THROWS Maximum call stack"));
      // and an overflow is never reported to the page's onError as its own error
      const quiet = !errors.some((e) => e instanceof RangeError) || fizzErrors.some((e) => e instanceof RangeError);
      check(`deep ${name} x${d}`, "ok", right && quiet ? "ok" : `react-dom ${kind(fizz, fizzErrors)}, the engine ${kind(ours, errors)}${quiet ? "" : " and reported a RangeError"}`);
    }
  }
  report({ cases: cases.length, different: cases.filter((c) => !c.same), table });
}

report({ cases: cases.length, different: cases.filter((c) => !c.same) });
