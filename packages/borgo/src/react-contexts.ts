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
// None of that is promised by React, so it is tried once before it is relied
// on. Where it does not hold, the pages in which something could ask whose
// they are (server pages) are refused, whole: which of their parts goes on in
// another's context is what could not be known.
import { AsyncLocalStorage } from "node:async_hooks";
import { drawnByReact, rawStore, type Home } from "./request-store";

type Part = { home: Home | null };
type Internals = { A: unknown };
type Render = (element: any, init: any) => Promise<ReadableStream & { allReady: Promise<void> }>;

export type ReactContexts = {
  /** From here on; an app that keeps nothing for a request does without. `asked`: its pages may ask whose they are. */
  follow(asked?: boolean): void;
  /** react-dom's, for pages that are followed. `noClient` in what it is given: a server page. */
  render: Render;
};

const PATIENCE = 5_000;

// one for each React there is: what it says of a part is said of every page
const made = new WeakMap<object, ReactContexts>();

export function reactContexts(React: typeof import("react"), render: Render, log: (line: string) => void = console.error): ReactContexts {
  const known = made.get(React);
  if (known) return known;
  let on = false;
  let asked = false;
  let trying: Promise<void> | null = null;
  const page = React.createContext<Home | null>(null) as import("react").Context<Home | null> & { _currentValue: Home | null };
  const drawn = new AsyncLocalStorage<Part>();
  const internals = (React as unknown as Record<string, Internals>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE!;
  // react-dom/server's, as a page it draws finds it: renderToString of a
  // component's own has another, and never waits
  let reactDom: unknown;
  let part: Part | null = null;

  const Followed = ({ home, children }: { home: Home | null; children?: import("react").ReactNode }) => {
    reactDom = internals.A;
    if (part) part.home = home;
    return React.createElement(page.Provider, { value: home }, children);
  };
  const homeHere = (): Home | null | undefined => {
    // (borgo's own renderer takes up nothing from inside a part: engine.js, pingTask)
    if (part) return page._currentValue;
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

  const install = () => {
    let now = internals.A;
    const held = Object.getOwnPropertyDescriptor(internals, "A");
    let before: unknown;
    let outside: Part | undefined;
    Object.defineProperty(internals, "A", {
      configurable: true,
      enumerable: true,
      get: () => now,
      set(next: unknown) {
        const was = now;
        now = next;
        held?.set?.call(internals, next);
        if (!part) {
          if (next === null || next !== reactDom) return;
          before = was;
          outside = rawStore(drawn);
          drawn.enterWith((part = { home: null }));
        } else if (next === before) {
          // the providers of the last part stay open when react-dom leaves it
          part.home ??= page._currentValue;
          part = null;
          drawn.enterWith(outside as Part);
        }
      },
    });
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
    drawnByReact.broken = `React ${React.version} does not say whose page react-dom draws, so a page of a server component that react-dom draws may not ask who its visitor is, and is refused: use the React version borgo-framework names in its package.json [BORGO_E4213]`;
    log(`borgo: ${drawnByReact.broken}`);
  };

  const follow = (asks = false) => {
    asked ||= asks;
    if (on || drawnByReact.broken) return;
    try {
      install();
    } catch {
      return broke();
    }
    on = true;
    drawnByReact.home = homeHere;
    let patience: ReturnType<typeof setTimeout>;
    const late = new Promise<boolean>((resolve) => (patience = setTimeout(() => resolve(false), PATIENCE)));
    trying = Promise.race([holds().catch(() => false), late]).then((yes) => {
      clearTimeout(patience);
      trying = null;
      if (!yes) broke();
    });
  };
  drawnByReact.follow = () => follow();

  const contexts: ReactContexts = {
    follow,
    render(element, init) {
      const go = () => {
        if (drawnByReact.broken && asked && init?.noClient) throw new Error(drawnByReact.broken);
        return on ? followed(element, init) : render(element, init);
      };
      // (in the context of whoever asked for the page: a promise of the platform keeps it)
      return trying ? trying.then(go) : new Promise((resolve) => resolve(go()));
    },
  };
  made.set(React, contexts);
  return contexts;
}
