// Whose request it is that react-dom draws a part of a page in. A part that
// waited is taken up again from wherever what it waited for was settled, and a
// thenable that is no promise of the platform's - a lazy query, a batch - is
// settled from inside another visitor's request: AsyncLocalStorage then holds
// that one's. borgo's own renderer goes back to the page's (engine.js,
// pingTask); react-dom's work is its own, so what borgo keeps for a request is
// read here through the page, and not through where the code happens to run
// (request-store.ts).
//
// The page carries its own context down its tree. React says when react-dom
// begins to draw and when it is done, by the dispatcher it sets for that long
// (internals.A): in between, the tree says whose page it is; what is awaited
// there and goes on later is told by `drawn`. A part whose tree says nothing
// is nobody's: a render the app started by itself.
//
// Each build of react-dom, and each renderer of a package, has a dispatcher
// of its own. Two are known: the one a page of borgo's was seen drawn with,
// and that of the same build's renderToString. All others draw for nobody.
// Their tree is never looked at: `page` still says there what the last page
// react-dom drew has left in it, whoever's that was.
//
// One is followed in a process, the first that asks to be: a React is known
// by its internals, which its namespace and its CommonJS exports share. What
// another React draws, or another build of react-dom/server, is nobody's, and
// whoever hands it here is told so.
//
// None of that is promised by React, so it is tried once before it is relied
// on. Where it does not hold nothing is answered, an app that has questions
// does not start, and server pages of one that has them later are refused.
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { drawnByReact, rawStore, type Home } from "./request-store";

// `ours`: drawn by the build that draws borgo's pages, so that its tree says whose it is
// `queued`: by a renderer whose documents share one queue, as those of react-reconciler do: the first part of one
// may be drawn in the turn of another's. react-dom/server begins each in the context it was asked for in
type Part = { home: Home | null; ours: boolean; queued: boolean };
type Internals = { A: unknown; H?: { useState?: unknown; useReducer?: unknown } | null };
// (between two components react-reconciler has one function for every hook, that throws; react-dom/server never)
const queues = ({ H }: Internals): boolean => !H?.useState || H.useState === H.useReducer;
// one dispatcher that was set over another: what to go back to, and in which copy of react
type Turn = { of: Internals; before: unknown; under: Turn | null; was: Part | null; outside: Part | undefined };
type Render = (element: any, init: any) => Promise<ReadableStream & { allReady: Promise<void> }>;
type Server = { renderToReadableStream: unknown; renderToString: unknown };

export type ReactContexts = {
  /** From here on; an app that keeps nothing for a request does without. `asked`: its pages may ask whose they are. */
  follow(asked?: boolean): void;
  /** Once it was tried: why this React cannot be followed, if it cannot. */
  ready(): Promise<string | null>;
  /** react-dom's, for pages that are followed. `noClient` in what it is given: a server page. */
  render: Render;
};

const PATIENCE = 5_000;

// one for each React there is and each build of react-dom/server it is drawn with
const made = new WeakMap<object, Map<unknown, ReactContexts>>();
// ...and those that were handed here: one bundled into a file of another name is not found by `loaded`
const handed = new Set<Internals>();

const INTERNALS = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";
// react as the process has loaded it, each copy of it there is by now
const loaded = (): Internals[] =>
  Object.entries(createRequire(import.meta.url).cache).flatMap(([file, module]) => (/[\\/]react[\\/]cjs[\\/]react\.\w+\.js$/.test(file) && module?.exports?.[INTERNALS]) || []);

export function reactContexts(React: typeof import("react"), server: Server, log: (line: string) => void = console.error): ReactContexts {
  const internals = (React as unknown as Record<string, Internals>)[INTERNALS]!;
  const render = server.renderToReadableStream as Render;
  // (one without them is not followed, whoever hands it)
  const react: object = internals && typeof internals === "object" ? internals : React;
  const builds = made.get(react) ?? new Map<unknown, ReactContexts>();
  made.set(react, builds);
  if (react === internals) handed.add(internals);
  const known = builds.get(render);
  if (known) return known;
  let on = false;
  // why this one is not followed, where another is
  let second: string | null = null;
  let asked = false;
  let trying: Promise<void> | null = null;
  const page = React.createContext<Home | null>(null) as import("react").Context<Home | null> & { _currentValue: Home | null };
  const drawn = new AsyncLocalStorage<Part>();
  // the two dispatchers that are known, as what they draw finds them:
  // renderToReadableStream's, and renderToString's, which never waits
  let streams: unknown;
  let strings: unknown;
  let part: Part | null = null;
  let turn: Turn | null = null;

  const Followed = ({ home, children }: { home: Home | null; children?: import("react").ReactNode }) => {
    streams = internals.A;
    if (part) [part.home, part.ours] = [home, true];
    return React.createElement(page.Provider, { value: home }, children);
  };
  const homeHere = (): Home | null | undefined => {
    // (borgo's own renderer takes up nothing from inside a part: engine.js, pingTask)
    if (part) return part.ours ? page._currentValue : null;
    const token = rawStore(drawn);
    return token && token.home;
  };

  // (one that is started from inside a page is of that page)
  const followed: Render = (element, init) => {
    const inside = homeHere();
    const home = inside === undefined ? (AsyncLocalStorage.snapshot() as Home) : inside;
    const draw = () => render(React.createElement(Followed, { home }, element), init);
    return home ? home(draw) : draw();
  };

  const Learns = () => ((strings = internals.A), null);
  const installed = new WeakSet<object>();
  const install = (internals: Internals) => {
    if (installed.has(internals)) return;
    let now = internals.A;
    const held = Object.getOwnPropertyDescriptor(internals, "A");
    Object.defineProperty(internals, "A", {
      configurable: true,
      enumerable: true,
      get: () => now,
      set(next: unknown) {
        const was = now;
        now = next;
        held?.set?.call(internals, next);
        if (turn?.of === internals && next === turn.before) {
          // the providers of the last part stay open when react-dom leaves it
          if (part?.ours) part.home ??= page._currentValue;
          part = turn.was;
          drawn.enterWith(turn.outside as Part);
          turn = turn.under;
        } else if (next !== null) {
          turn = { of: internals, before: was, under: turn, was: part, outside: rawStore(drawn) };
          // (a text is drawn by whoever asks for it, in what is being drawn there or in nothing)
          if (next !== strings) {
            drawnByReact.began?.();
            drawn.enterWith((part = { home: null, ours: next === streams, queued: queues(internals) }));
          }
        }
      },
    });
    installed.add(internals);
  };
  const aside: Home = (run) => {
    const was = part;
    part = null;
    try {
      return run();
    } finally {
      part = was;
    }
  };

  // a small page that waits and is taken up from somebody else's context: is it told for what it is?
  const holds = async (): Promise<boolean> => {
    const whose = new AsyncLocalStorage<string>();
    const says = () => {
      const home = homeHere();
      return home === undefined ? "nothing" : home === null ? "nobody" : home(() => rawStore(whose));
    };
    const said: unknown[] = [];
    // (React asks a thenable twice: for its value, and to be called back)
    const called: ((value: string) => void)[] = [];
    const waits = new Promise<void>((reached) => {
      const row = { then: (ok: (value: string) => void) => (called.push(ok), reached()) };
      const Asks = async () => (said.push(says()), await null, said.push(says()), null);
      const Waits = () => (React.use(row as unknown as PromiseLike<string>), React.createElement(Asks as never));
      void whose.run("its own", () => followed(React.createElement(Waits), {})).then((stream) => new Response(stream).text()).then(() => done(said), () => done([]));
    });
    let done: (said: unknown[]) => void = () => {};
    const over = new Promise<unknown[]>((resolve) => (done = resolve));
    await waits;
    whose.run("another's", () => called.forEach((ok) => ok("")));
    return (await over).join() === "its own,its own";
  };

  const broke = () => {
    on = false;
    drawnByReact.broken = `React ${React.version} does not say whose page react-dom draws, so nothing may ask who its visitor is - permissions, borgo-framework/keep: use the React version borgo-framework names in its package.json [BORGO_E4213]`;
    log(`borgo: ${drawnByReact.broken}`);
  };

  // another is followed: what this one draws is nobody's there too, and is not left to the context it runs in
  const refuse = () => {
    if (second) return;
    second = `pages are drawn by two Reacts, or two builds of react-dom/server, in this process, and borgo follows the first alone: nothing may ask who its visitor is on a page of the other (React ${React.version}). Install one react for all - borgo doctor names what brings its own [BORGO_E4213]`;
    log(`borgo: ${second}`);
    try {
      drawnByReact.sees?.(internals);
    } catch {
      broke();
    }
  };

  const follow = (asks = false) => {
    asked ||= asks;
    if (on || drawnByReact.broken) return;
    if (drawnByReact.home) return refuse();
    try {
      (server.renderToString as (element: unknown) => string)(React.createElement(Learns));
      install(internals);
      // (what another copy of react draws is nobody's; one that is loaded later is not seen, and is said by borgo doctor)
      for (const other of new Set([...loaded(), ...handed])) if (other !== internals) install(other);
    } catch {
      return broke();
    }
    on = true;
    Object.assign(drawnByReact, { home: homeHere, aside, sees: install, queued: () => (part ?? rawStore(drawn))?.queued !== false });
    let patience: ReturnType<typeof setTimeout>;
    const late = new Promise<boolean>((resolve) => (patience = setTimeout(() => resolve(false), PATIENCE)));
    trying = Promise.race([holds().catch(() => false), late]).then((yes) => {
      clearTimeout(patience);
      trying = null;
      if (!yes) broke();
    });
  };
  // (cache() asks the one that was there first)
  drawnByReact.follow ??= () => follow();

  const contexts: ReactContexts = {
    follow,
    ready: async () => (await trying, drawnByReact.broken ?? second),
    render(element, init) {
      const go = () => {
        if (!on && !drawnByReact.broken && drawnByReact.home) refuse();
        const why = drawnByReact.broken ?? second;
        if (why && asked && init?.noClient) throw new Error(why);
        return on ? followed(element, init) : render(element, init);
      };
      // (in the context of whoever asked for the page: a promise of the platform keeps it)
      return trying ? trying.then(go) : new Promise((resolve) => resolve(go()));
    },
  };
  builds.set(render, contexts);
  return contexts;
}
