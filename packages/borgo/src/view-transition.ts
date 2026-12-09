// View transitions on client navigation. A hydrated page is changed by the
// runtime, not by a document load, so the browser's cross-document transition
// - @view-transition { navigation: auto } - never ran between two such pages:
// the runtime commits the new page inside document.startViewTransition
// instead, and the same ::view-transition rules and view-transition-name
// elements animate it. Shared by the runtime, which decides per navigation,
// and the render service, which refuses a value that is not a word at boot.

type Saying = { viewTransition?: unknown };

// what a page says, or the nearest of its layouts that says, innermost
// first: a page's own export wins over its layouts', a layout's over the
// layouts around it, and pages/_layout.tsx's is the whole app's. False when
// nothing says: transitions are asked for, an app that never says navigates
// as it did before 1.4
export function viewTransitionOf(module: Saying, layouts: readonly Saying[]): boolean {
  if (typeof module.viewTransition === "boolean") return module.viewTransition;
  for (let i = layouts.length - 1; i >= 0; i--) {
    const said = layouts[i]!.viewTransition;
    if (typeof said === "boolean") return said;
  }
  return false;
}

// refused at boot, naming the file: `viewTransition = "on"` would otherwise
// read as nothing said, and leave the app without the transitions it asked for
export function checkViewTransitions(routes: ReadonlyArray<{ file: string; module: Saying; layouts: readonly Saying[] }>): void {
  const problems = new Set<string>();
  for (const route of routes) {
    for (const module of [...route.layouts, route.module]) {
      const said = module.viewTransition;
      if (said === undefined || typeof said === "boolean") continue;
      const where = module === route.module ? `pages/${route.file}` : `a layout of pages/${route.file}`;
      problems.add(`${where}: viewTransition is true or false, and it is ${JSON.stringify(said) ?? typeof said}`);
    }
  }
  if (problems.size) throw new Error(`borgo: ${[...problems].join("\n  ")}`);
}

// The types a navigation's transition carries, for CSS to tell the
// directions apart - html:active-view-transition-type(back) - where the
// browser takes types: "forward" for a link followed and a step forward
// through history, "back" for a step back, "replace" for an address replaced.
export type TransitionDirection = "forward" | "back" | "replace";

type ViewTransitionLike = { ready?: Promise<unknown>; finished?: Promise<unknown>; updateCallbackDone?: Promise<unknown> };
type DocumentWithTransitions = {
  startViewTransition?: (update: (() => void) | { update: () => void; types?: string[] }) => ViewTransitionLike;
};

// whether this browser can run one, and the visitor has not asked for less motion
export function transitionsAvailable(doc: unknown = globalThis.document, media = globalThis.matchMedia): boolean {
  if (!doc || typeof (doc as DocumentWithTransitions).startViewTransition !== "function") return false;
  try {
    if (typeof media === "function" && media("(prefers-reduced-motion: reduce)").matches) return false;
  } catch {}
  return true;
}

// whether the browser takes a transition's types: startViewTransition given
// an object where it expects a function would throw, so it is asked first
const takesTypes = () => {
  const ctor = (globalThis as { ViewTransition?: { prototype: object } }).ViewTransition;
  return !!ctor && "types" in ctor.prototype;
};

// Runs commit inside a view transition, synchronously inside its update
// callback - flushSync makes react's render of the new page finish there, so
// the browser's snapshot after the callback is the new page. A transition
// skipped or refused still runs the commit, and its rejections are nobody's
// error: a skipped transition rejects `ready`, and that is not a failure of
// the page.
export function commitInTransition(commit: () => void, flushSync: (fn: () => void) => void, direction: TransitionDirection, doc: unknown = globalThis.document): void {
  const start = (doc as DocumentWithTransitions).startViewTransition!.bind(doc);
  let done = false;
  const update = () => {
    if (done) return;
    done = true;
    flushSync(commit);
  };
  let transition: ViewTransitionLike;
  try {
    transition = takesTypes() ? start({ update, types: [direction] }) : start(update);
  } catch {
    update();
    return;
  }
  for (const promise of [transition?.ready, transition?.finished, transition?.updateCallbackDone]) promise?.catch(() => {});
}
