// Whose request it is that react-dom draws a part of a page in. A part that
// waited is taken up again from wherever what it waited for was settled, and a
// thenable that is no promise of the platform's - a lazy query, a batch - is
// settled from inside another visitor's request: AsyncLocalStorage then holds
// that one's. borgo's own renderer goes back to the page's (engine.js,
// pingTask); react-dom's work is its own, so what borgo keeps for a request is
// read here through the page, and not through where the code happens to run.
//
// The page carries its own context down its tree. React says when react-dom
// begins to draw and when it is done, by the dispatcher it sets for that long
// (internals.A): in between, the tree says whose page it is; what is awaited
// there and goes on later is told by `drawn`, filled in as react-dom ends.
import { AsyncLocalStorage } from "node:async_hooks";

// what a request's own context is, whoever is running
type Home = <R>(run: () => R) => R;
type Internals = { A: unknown };
type Render = (element: any, init: any) => Promise<ReadableStream & { allReady: Promise<void> }>;

export type ReactContexts = {
  /** What it keeps itself. */
  store: AsyncLocalStorage<unknown>;
  /** What a store of borgo's holds for the page in hand. */
  here<T>(store: AsyncLocalStorage<T>): T | undefined;
  /** From here on; an app that keeps nothing for a request does without. */
  follow(): void;
  /** react-dom's, for pages that are followed. */
  render: Render;
};

export function reactContexts(React: typeof import("react"), render: Render): ReactContexts {
  let on = false;
  const page = React.createContext<Home | null>(null) as import("react").Context<Home | null> & { _currentValue: Home | null };
  const drawn = new AsyncLocalStorage<{ home: Home | null }>();
  const internals = (React as unknown as Record<string, Internals>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE!;
  // react-dom/server's, as a page it draws finds it: renderToString of a
  // component's own has another, and never waits
  let reactDom: unknown;
  let part: { home: Home | null } | null = null;

  const Followed = ({ home, children }: { home: Home; children?: import("react").ReactNode }) => {
    reactDom = internals.A;
    return React.createElement(page.Provider, { value: home }, children);
  };

  return {
    store: drawn,
    here(store) {
      const home = !on ? null : part ? page._currentValue : drawn.getStore()?.home;
      return home ? home(() => store.getStore()) : store.getStore();
    },
    follow() {
      if (on) return;
      on = true;
      let now = internals.A;
      const held = Object.getOwnPropertyDescriptor(internals, "A");
      let before: unknown;
      let outside: { home: Home | null } | undefined;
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
            outside = drawn.getStore();
            drawn.enterWith((part = { home: null }));
          } else if (next === before) {
            // the providers of the last part stay open when react-dom leaves
            // it; none are after a page's first, which began where it belongs
            part.home = page._currentValue;
            part = null;
            drawn.enterWith(outside as { home: Home | null });
          }
        },
      });
    },
    render: (element, init) => render(on ? React.createElement(Followed, { home: AsyncLocalStorage.snapshot() as Home }, element) : element, init),
  };
}
