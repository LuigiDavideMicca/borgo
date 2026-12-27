// Interleavings of async components, use(), promises as children, context and Suspense, generated: each tree is
// rendered by react-dom/server and by the engine, with fresh promises each time.
//   - every component that reads something writes a marker "[u7=v7]" / "[c3=x]" whose right value the generator
//     knows: both outputs must hold every marker exactly once, with its own value (use(p2) must give p2's value);
//   - a tree without a Suspense boundary is the same BYTES from both (nothing streams: react waits for the root);
//   - an async component is called as many times by the engine as by react-dom/server (once: a retry starts from
//     the promise it returned);
//   - the two render AT ONCE in this process, as a server has them, and share the app's context objects.
import * as React from "react";
import { renderToReadableStream } from "react-dom/server";
import { collect, engine, FULL, renderToHtml, report } from "../engine";

const h = React.createElement;
const N = Number(process.env.TREES ?? 0) || (FULL ? 3000 : 400);
let seed = Number(process.argv[2] ?? 1) >>> 0 || 1;
const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };
const pick = (n: number) => Math.floor(rnd() * n);
const later = <T,>(v: T, ms: number): Promise<T> => (ms < 0 ? Promise.resolve(v) : new Promise((r) => setTimeout(() => r(v), ms)));
const delay = () => (rnd() < 0.3 ? -1 : pick(4));

// rules: the tree as react-dom/server is given it - see kind 9
type Counts = { asyncCalls: number; calls: number; rules?: boolean };
type Plan = { build: (c: Counts) => React.ReactNode; markers: string[]; suspense: boolean; shape: string[] };
const Ctx = React.createContext("root");

// a tree as a recipe, so that each render gets promises of its own; `uid` numbers the markers
function plan(withSuspense: boolean): Plan {
  let uid = 0;
  const markers: string[] = [];
  const shape: string[] = [];
  let suspense = false;
  type Make = (c: Counts) => React.ReactNode;
  function node(depth: number, ctx: string): Make {
    const kind = depth > 4 ? 0 : pick(withSuspense ? 11 : 10);
    const at = shape.length; shape.push("");
    const made = make(kind, depth, ctx, (label) => { shape[at] = "  ".repeat(depth) + label; });
    return made;
  }
  function make(kind: number, depth: number, ctx: string, say: (label: string) => void): Make {
    const kids = (c = ctx): Make[] => Array.from({ length: depth > 3 ? pick(2) : 1 + pick(3) }, () => node(depth + 1, c));
    switch (kind) {
      default:
      case 0: { const id = uid++; markers.push(`[t${id}]`); say(`text t${id}`); return (c) => h("span", null, `[t${id}]`); }
      case 1: { say("div"); const ks = kids(); return (c) => h("div", null, ...ks.map((k) => k(c))); }
      case 2: { // an async component: awaits, then returns its subtree
        const ks = kids(), d = delay(), id = uid++; markers.push(`[a${id}]`); say(`async a${id} after ${d}`);
        return (c) => { const A = async () => { c.asyncCalls++; await later(0, d); return h("section", null, `[a${id}]`, ...ks.map((k) => k(c))); }; return h(A); };
      }
      case 3: { // use(p): the marker carries the value THIS promise resolves to
        const ks = kids(), d = delay(), id = uid++; markers.push(`[u${id}=v${id}]`); say(`use u${id} after ${d}`);
        return (c) => { const p = later(`v${id}`, d); const U = () => { c.calls++; return h("p", null, `[u${id}=${React.use(p)}]`, ...ks.map((k) => k(c))); }; return h(U); };
      }
      case 4: { // two promises in one component, the second often the slower
        const d1 = delay(), d2 = delay(), id = uid++, id2 = uid++; markers.push(`[u${id}=v${id}]`, `[u${id2}=v${id2}]`); say(`use two u${id} after ${d1}, u${id2} after ${d2}`);
        const ks = kids();
        return (c) => { const p1 = later(`v${id}`, d1), p2 = later(`v${id2}`, d2); const U2 = () => { const a = React.use(p1), b = React.use(p2); return h("p", null, `[u${id}=${a}]`, `[u${id2}=${b}]`, ...ks.map((k) => k(c))); }; return h(U2); };
      }
      case 5: { // a promise of an element, as a child
        const k = node(depth + 1, ctx), d = delay(); say(`promise child after ${d}`);
        return (c) => h("div", null, later(k(c), d) as never);
      }
      case 6: { // a provider, and under it readers by use(Context) and by a Consumer
        const v = `x${uid++}`; say(`provider ${v}`); const ks = kids(v);
        return (c) => h(Ctx, { value: v }, ...ks.map((k) => k(c)));
      }
      case 7: { const id = uid++; markers.push(`[c${id}=${ctx}]`); const viaUse = rnd() < 0.5; say(`reader c${id} ${viaUse ? "use" : "Consumer"}`);
        // @ts-expect-error a shape React's types do not describe, on purpose
        return (c) => (viaUse ? h(() => h("em", null, `[c${id}=${React.use(Ctx)}]`)) : h(Ctx.Consumer, null, (v: string) => h("em", null, `[c${id}=${v}]`)));
      }
      case 8: { // an async component whose subtree reads a promise made by the caller: the reviewer's shape
        const d = delay(), d2 = delay(), id = uid++; markers.push(`[u${id}=v${id}]`); say(`async after ${d} with use u${id} after ${d2}`);
        return (c) => { const p2 = later(`v${id}`, d2); const B = ({ p }: { p: Promise<string> }) => h("i", null, `[u${id}=${React.use(p)}]`); const A = async () => { c.asyncCalls++; await later(0, d); return h("div", null, h(B, { p: p2 })); }; return h(A); };
      }
      case 9: { // use() in a Consumer's function or in a class's render, then a component that reads a promise of its own
        // (the second review's shape). Outside React's rules, and react-dom/server keeps the state of such a use()
        // from one render to the next, so its answer depends on what it rendered before: it is given the same
        // render function as a function component, which writes the same bytes
        const ks = kids(), d1 = delay(), d2 = delay(), id = uid++, id2 = uid++, inClass = rnd() < 0.5; markers.push(`[u${id}=v${id}]`, `[u${id2}=v${id2}]`); say(`use u${id} after ${d1} in ${inClass ? "a class's render" : "a Consumer's function"}, then use u${id2} after ${d2}`);
        return (c) => {
          const p1 = later(`v${id}`, d1), p2 = later(`v${id2}`, d2);
          const B = ({ p }: { p: Promise<string> }) => h("i", null, `[u${id2}=${React.use(p)}]`);
          const render = () => h("p", null, `[u${id}=${React.use(p1)}]`, h(B, { p: p2 }), ...ks.map((k) => k(c)));
          if (c.rules) return h(() => render());
          if (inClass) return h(class extends React.Component { render() { return render(); } });
          // @ts-expect-error a shape React's types do not describe, on purpose
          return h(Ctx.Consumer, null, render);
        };
      }
      case 10: { suspense = true; say("suspense"); const ks = kids(); return (c) => h(React.Suspense, { fallback: h("b", null, "~") }, ...ks.map((k) => k(c))); }
    }
  }
  const root = node(0, "root");
  return { build: (c) => h("main", null, root(c)), markers, suspense, shape };
}

async function byReact(el: React.ReactNode): Promise<string> {
  const errors: unknown[] = [];
  const s = await renderToReadableStream(el, { onError: (e) => { errors.push(e); } });
  await s.allReady;
  const html = await new Response(s).text();
  if (errors.length) throw new Error("react-dom reported " + String(errors[0]));
  return html;
}
async function byEngine(el: React.ReactNode): Promise<string | null> {
  const errors: unknown[] = [];
  try {
    const html = (await collect(renderToHtml(el, { onError: (e: unknown) => { errors.push(e); } }))).html;
    if (errors.length) throw new Error("the engine reported " + String(errors[0]));
    return html;
  } catch (e) {
    if (e instanceof engine.Unsupported) return null;
    throw e;
  }
}
// every marker once, with its value; and no marker of the same id with another value
function held(html: string, markers: string[]): string | null {
  for (const m of markers) {
    const n = html.split(m).length - 1;
    if (n !== 1) {
      const id = m.slice(0, m.indexOf("=") < 0 ? m.length - 1 : m.indexOf("=") + 1);
      const at = html.indexOf(id);
      return `${m} is there ${n} time(s)${at >= 0 ? `; the document has ${JSON.stringify(html.slice(at, at + 40))}` : ""}`;
    }
  }
  return null;
}

// a render that never ends is a finding, not a hung test
const within = <T,>(p: Promise<T>, who: string): Promise<T> => Promise.race([p, new Promise<never>((_r, rej) => setTimeout(() => rej(new Error(`${who} did not finish in 4 s`)), 4000))]);
if (process.argv[3] === "show") {
  const p = plan(process.argv[4] === "s");
  console.log(p.shape.join("\n"));
  console.log("react ", await within(byReact(p.build({ asyncCalls: 0, calls: 0, rules: true })), "react-dom").catch((e) => String(e)));
  console.log("engine", await within(byEngine(p.build({ asyncCalls: 0, calls: 0 })), "the engine").catch((e) => String(e)));
  process.exit(0);
}
let trees = 0, bytes = 0, streamed = 0, handedBack = 0, asyncCalls = 0;
const wrong: string[] = [];
for (let i = 0; i < N; i++) {
  const at = seed;
  const p = plan(i % 2 === 1);
  try {
    // both at once, as a server has them: a page react-dom/server is streaming beside pages of the engine
    const cf = { asyncCalls: 0, calls: 0, rules: true }, co = { asyncCalls: 0, calls: 0 };
    const [f, o] = await Promise.all([within(byReact(p.build(cf)), "react-dom"), within(byEngine(p.build(co)), "the engine")]);
    trees++;
    const fr = held(f, p.markers);
    if (fr) { wrong.push(`seed ${at}: react-dom itself: ${fr}`); continue; }
    if (o === null) { handedBack++; continue; }
    // an async component is called once by both: a retry starts from the promise it returned, not from it
    if (co.asyncCalls !== cf.asyncCalls) { wrong.push(`seed ${at}: async components were called ${co.asyncCalls} times by the engine, ${cf.asyncCalls} by react-dom`); continue; }
    asyncCalls += co.asyncCalls;
    const er = held(o, p.markers);
    if (er) { wrong.push(`seed ${at}: the engine: ${er}`); continue; }
    if (!p.suspense) {
      if (f === o) bytes++;
      else { let j = 0; while (f[j] === o[j]) j++; wrong.push(`seed ${at}: bytes at ${j}: react-dom ${JSON.stringify(f.slice(Math.max(0, j - 40), j + 60))} engine ${JSON.stringify(o.slice(Math.max(0, j - 40), j + 60))}`); }
    } else streamed++;
  } catch (e) {
    wrong.push(`seed ${at}: threw ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
  if (wrong.length >= 8) break;
}
report({ trees, bytes, streamed, handedBack, asyncCalls, wrong });
