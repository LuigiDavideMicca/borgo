// Runtime of the static-segment transform (server build only). No React import: the transformed module passes
// its own createElement, so the elements belong to the app's React.
// what Fizz sees on a fallback: the original JSX. `f` is that function, or (one list per build) its number in the list
// The renderer knows these two functions by identity (engine.js, markOf) and writes their elements from `html`
// and `t` without calling them. No marker property: one could be inherited.
export function StaticHtml(props) { return typeof props.f === "number" ? one(props.f)() : props.f(); }
export function Template(props) { return typeof props.f === "number" ? one(props.f)(props.h) : props.f(props.h); }
export const __ssrS = (ce, html, f, key) => ce(StaticHtml, key === undefined ? { html, f } : { key, html, f });
// xs.map(cb) where the result is rendered: the compiled callback only when `map` is the array's own, so that the
// elements it returns go into a plain array and from there to the renderer; anything else gets the callback as written
const arrayMap = Array.prototype.map;
export const __ssrM = (xs, compiled, plain) => xs.map(Array.isArray(xs) && xs.map === arrayMap ? compiled : plain);
export const __ssrT = (ce, t, h, f, key) => ce(Template, key === undefined ? { t, h, f } : { key, t, h, f });
// ---- lazy fallbacks: the original JSX of a module lives in a sibling chunk that is imported only when a page is
// handed back to Fizz. `loadFallbacks()` is awaited by the engine wrapper before it calls Fizz; a fallback reached
// without it (somebody else rendering these elements with react-dom) suspends on the import, which Fizz waits for.
const regs = [];
let waiting = 0;
export function __ssrF(load, ce) {
  const reg = { load, ce, list: null, p: null };
  regs.push(reg);
  waiting++;
  return (i) => (h) => {
    if (reg.list === null) throw (reg.p ??= fetchReg(reg));
    return reg.list[i](h);
  };
}
const fetchReg = (reg) => (reg.load === null ? allLoad() : reg.load().then((m) => { reg.list = m.__ssrFallback(reg.ce); waiting--; }));
export function loadFallbacks() {
  if (waiting === 0) return null; // nothing to wait for: the caller stays synchronous
  return Promise.all(regs.map((reg) => (reg.list === null ? (reg.p ??= fetchReg(reg)) : null)));
}
export const fallbackState = () => ({ modules: regs.length, loaded: regs.length - waiting });
// ---- one list per build (static-runtime-bundle.js registers the loader, once)
let all = null, allLoad = null, allP = null;
export function __ssrAll(load, ce) { allLoad = () => load().then((m) => { all = m.__ssrFallback(ce); waiting--; }); waiting++; regs.push({ get list() { return all; }, get p() { return allP; }, set p(v) { allP = v; }, load: null, ce }); }
function one(i) {
  if (all === null) throw (allP ??= allLoad());
  return all[i];
}
