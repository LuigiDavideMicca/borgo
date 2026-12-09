// what decides whether a client navigation runs inside a view transition, and
// how the commit is run inside one: the pieces, without a browser. The
// runtime wired to them is view-transition-dom.test.ts
import { describe, expect, test } from "bun:test";
import { checkViewTransitions, commitInTransition, transitionsAvailable, viewTransitionOf } from "../src/view-transition";

describe("viewTransitionOf: the page's word, else the nearest layout's, else no", () => {
  // opt-in: an app that says nothing navigates as it did before 1.4
  test("nothing said is no transition", () => {
    expect(viewTransitionOf({}, [])).toBe(false);
    expect(viewTransitionOf({}, [{}, {}])).toBe(false);
  });

  test("the page's own export wins over every layout", () => {
    expect(viewTransitionOf({ viewTransition: false }, [{ viewTransition: true }])).toBe(false);
    expect(viewTransitionOf({ viewTransition: true }, [{ viewTransition: false }])).toBe(true);
  });

  test("the innermost layout that says decides; the root layout is the whole app's switch", () => {
    expect(viewTransitionOf({}, [{ viewTransition: true }, {}])).toBe(true);
    expect(viewTransitionOf({}, [{ viewTransition: false }, {}])).toBe(false);
    expect(viewTransitionOf({}, [{ viewTransition: false }, { viewTransition: true }])).toBe(true);
    expect(viewTransitionOf({}, [{ viewTransition: true }, { viewTransition: false }])).toBe(false);
  });

  test("a value that is not a word is no word", () => {
    expect(viewTransitionOf({ viewTransition: "off" as never }, [{ viewTransition: false }])).toBe(false);
    expect(viewTransitionOf({ viewTransition: "on" as never }, [])).toBe(false);
  });
});

describe("checkViewTransitions refuses at boot what is not true or false", () => {
  test("true, false and nothing pass", () => {
    expect(() =>
      checkViewTransitions([
        { file: "a.tsx", module: { viewTransition: false }, layouts: [{ viewTransition: true }] },
        { file: "b.tsx", module: {}, layouts: [] },
      ]),
    ).not.toThrow();
  });

  test("a string on a page, and a number on a layout, are named by file", () => {
    expect(() => checkViewTransitions([{ file: "blog/[slug].tsx", module: { viewTransition: "off" }, layouts: [] }])).toThrow(
      'pages/blog/[slug].tsx: viewTransition is true or false, and it is "off"',
    );
    expect(() => checkViewTransitions([{ file: "a.tsx", module: {}, layouts: [{ viewTransition: 0 }] }])).toThrow(
      "a layout of pages/a.tsx: viewTransition is true or false, and it is 0",
    );
  });
});

describe("transitionsAvailable", () => {
  const matching = (reduce: boolean) => ((query: string) => ({ matches: reduce && query.includes("reduce") })) as unknown as typeof matchMedia;

  test("a document without startViewTransition has none", () => {
    expect(transitionsAvailable({}, matching(false))).toBe(false);
    expect(transitionsAvailable(undefined, matching(false))).toBe(false);
  });

  test("a document with it has them, unless the visitor asked for less motion", () => {
    const doc = { startViewTransition: () => ({}) };
    expect(transitionsAvailable(doc, matching(false))).toBe(true);
    expect(transitionsAvailable(doc, matching(true))).toBe(false);
  });

  test("a matchMedia that throws, or none, does not keep the transition away", () => {
    const doc = { startViewTransition: () => ({}) };
    expect(transitionsAvailable(doc, (() => { throw new Error("no"); }) as never)).toBe(true);
    expect(transitionsAvailable(doc, undefined as never)).toBe(true);
  });
});

describe("commitInTransition", () => {
  const rejected = () => {
    const p = Promise.reject(new Error("Transition was skipped"));
    return p;
  };

  test("the commit runs inside the update callback, under flushSync, once", async () => {
    const order: string[] = [];
    let update: (() => void) | undefined;
    const doc = {
      startViewTransition(arg: unknown) {
        update = typeof arg === "function" ? (arg as () => void) : (arg as { update: () => void }).update;
        order.push("started");
        return {};
      },
    };
    commitInTransition(() => order.push("commit"), (fn) => (order.push("flushSync"), fn()), "forward", doc);
    expect(order).toEqual(["started"]);
    update!();
    update!();
    expect(order).toEqual(["started", "flushSync", "commit"]);
  });

  test("a browser that takes types is handed the direction", () => {
    const g = globalThis as { ViewTransition?: unknown };
    const before = g.ViewTransition;
    g.ViewTransition = class {
      get types() {
        return new Set();
      }
    };
    try {
      let given: unknown;
      const doc = {
        startViewTransition(arg: unknown) {
          given = arg;
          return {};
        },
      };
      commitInTransition(() => {}, (fn) => fn(), "back", doc);
      expect(given).toMatchObject({ types: ["back"] });
      expect(typeof (given as { update: unknown }).update).toBe("function");
    } finally {
      g.ViewTransition = before;
    }
  });

  test("one that does not is handed the callback alone", () => {
    const g = globalThis as { ViewTransition?: unknown };
    const before = g.ViewTransition;
    g.ViewTransition = class {};
    try {
      let given: unknown;
      const doc = {
        startViewTransition(arg: unknown) {
          given = arg;
          return {};
        },
      };
      commitInTransition(() => {}, (fn) => fn(), "forward", doc);
      expect(typeof given).toBe("function");
      delete g.ViewTransition;
      commitInTransition(() => {}, (fn) => fn(), "forward", doc);
      expect(typeof given).toBe("function");
    } finally {
      g.ViewTransition = before;
    }
  });

  test("a start that throws still commits", () => {
    let committed = false;
    const doc = {
      startViewTransition() {
        throw new Error("InvalidStateError");
      },
    };
    commitInTransition(() => (committed = true), (fn) => fn(), "forward", doc);
    expect(committed).toBe(true);
  });

  // a skipped transition rejects ready: not the page's failure, and an
  // unhandled rejection would put the dev overlay over a page that works
  test("a skipped transition's rejections are handled", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
      const doc = { startViewTransition: () => ({ ready: rejected(), finished: rejected(), updateCallbackDone: rejected() }) };
      commitInTransition(() => {}, (fn) => fn(), "forward", doc);
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listener);
    }
  });
});
