// BORGO_VITALS on the render service's side: the settings, the script every
// document carries, and what the script measures and posts - run here against
// a browser's performance timeline played back by hand.
import { describe, expect, test } from "bun:test";
import { renderPage, vitalsSetting, type RenderPageOptions, type ShellParts } from "../src/util";
import { VITALS_PATH, vitalsScript, vitalsTag } from "../src/vitals";
import type { PageModule, Route } from "../src/router";

describe("vitalsSetting", () => {
  test("off unless asked, on with a sample of every page view", () => {
    expect(vitalsSetting({})).toBeNull();
    expect(vitalsSetting({ BORGO_VITALS: "0" })).toBeNull();
    expect(vitalsSetting({ BORGO_VITALS: "1" })).toEqual({ sample: 1 });
    expect(vitalsSetting({ BORGO_VITALS: "true", BORGO_VITALS_SAMPLE: "0.1" })).toEqual({ sample: 0.1 });
  });

  test("a sample that is not a share refuses the boot, on or off", () => {
    for (const v of ["0", "1.5", "-1", "NaN", "half", " ", "10%", "Infinity"]) {
      expect(() => vitalsSetting({ BORGO_VITALS: "1", BORGO_VITALS_SAMPLE: v })).toThrow("BORGO_VITALS_SAMPLE: invalid value");
      expect(() => vitalsSetting({ BORGO_VITALS_SAMPLE: v })).toThrow("BORGO_VITALS_SAMPLE");
    }
  });

  // a static host has no /_vitals to post to
  test("borgo export writes no script", () => {
    expect(vitalsSetting({ BORGO_VITALS: "1", BORGO_STATIC: "1" })).toBeNull();
  });
});

describe("the script's text", () => {
  const script = vitalsScript(0.25);

  // the go front hashes a nonced inline script for a copy a CDN keeps, and
  // refuses one whose text opens a comment; and nothing may end the element
  test("holds nothing that ends the element or opens a comment, and no nonce slot", () => {
    expect(script).not.toContain("</");
    expect(script).not.toContain("<!--");
    expect(script).not.toContain("nonce");
  });

  test("is small", () => {
    expect(new TextEncoder().encode(script).byteLength).toBeLessThan(2048);
  });

  test("tosses the sample's coin first, and posts to its own origin without a cookie", () => {
    expect(script).toMatch(/^\(function\(\)\{if\(Math\.random\(\)>=0\.25\)return;/);
    expect(script).toContain(`fetch("${VITALS_PATH}"`);
    expect(script).toContain('credentials:"omit"');
    expect(script).toContain("keepalive:!0");
  });

  test("the tag carries the document's nonce", () => {
    expect(vitalsTag("x()", ' nonce="abc"')).toBe('<script nonce="abc">x()</script>');
    expect(vitalsTag("x()", "")).toBe("<script>x()</script>");
  });
});

// a browser, played back: the entries each observer is handed, the events the
// page dispatches, and the one fetch the script makes
type Entry = Record<string, unknown>;
function play(sample: number, timeline: { navigation?: Entry; entries: Record<string, Entry[]> }, options: { random?: number; coarse?: boolean } = {}) {
  const observers: Array<{ type: string; cb: (list: { getEntries: () => Entry[] }) => void }> = [];
  const listeners: Record<string, Array<() => void>> = {};
  const posts: Array<{ url: string; init: RequestInit }> = [];
  const doc = { visibilityState: "visible" };
  class FakeObserver {
    constructor(private cb: (list: { getEntries: () => Entry[] }) => void) {}
    observe(o: { type: string; buffered?: boolean }) {
      if (!(o.type in timeline.entries)) throw new TypeError("unsupported entry type");
      observers.push({ type: o.type, cb: this.cb });
      // buffered: what happened before the script ran is handed over at once
      if (o.buffered) this.cb({ getEntries: () => timeline.entries[o.type]! });
    }
  }
  const run = new Function("performance", "location", "matchMedia", "PerformanceObserver", "addEventListener", "document", "fetch", "Math", vitalsScript(sample));
  const perf = { now: () => 10_000, getEntriesByType: (t: string) => (t === "navigation" && timeline.navigation ? [timeline.navigation] : []) };
  const math = Object.create(Math, { random: { value: () => options.random ?? 0 } });
  run(
    perf,
    { pathname: "/blog/hello" },
    (q: string) => ({ matches: !!options.coarse && q.includes("coarse") }),
    FakeObserver,
    (type: string, fn: () => void) => (listeners[type] ??= []).push(fn),
    doc,
    (url: string, init: RequestInit) => (posts.push({ url, init }), Promise.resolve(new Response(null, { status: 204 }))),
    math,
  );
  return {
    observers,
    posts,
    // more entries arrive later, as the page lives
    add(type: string, more: Entry[]) {
      for (const o of observers) if (o.type === type) o.cb({ getEntries: () => more });
    },
    fire(type: string) {
      for (const fn of listeners[type] ?? []) fn();
    },
    hide() {
      doc.visibilityState = "hidden";
      for (const fn of listeners.visibilitychange ?? []) fn();
    },
    report: () => (posts.length ? JSON.parse(String(posts[0]!.init.body)) : null),
  };
}

const supported = { paint: [], "largest-contentful-paint": [], "layout-shift": [], event: [], "first-input": [] } as Record<string, Entry[]>;

describe("what the script measures", () => {
  test("TTFB, FCP and LCP from the timeline, CLS 0 where nothing shifted, posted once when the page is hidden", () => {
    const page = play(1, {
      navigation: { responseStart: 120.4, activationStart: 0 },
      entries: {
        ...supported,
        paint: [{ name: "first-paint", startTime: 250 }, { name: "first-contentful-paint", startTime: 300.6 }],
        "largest-contentful-paint": [{ startTime: 500 }, { startTime: 900.2 }],
      },
    });
    expect(page.posts).toEqual([]);
    page.hide();
    page.hide();
    page.fire("pagehide");
    expect(page.posts).toHaveLength(1);
    expect(page.posts[0]!.url).toBe("/_vitals");
    expect(page.posts[0]!.init).toMatchObject({ method: "POST", keepalive: true, credentials: "omit" });
    expect(page.report()).toEqual({ p: "/blog/hello", d: "desktop", TTFB: 120, FCP: 301, LCP: 900, CLS: 0 });
  });

  test("LCP stops at the visitor's first input", () => {
    const page = play(1, { entries: { ...supported, "largest-contentful-paint": [{ startTime: 400 }] } });
    page.fire("pointerdown");
    page.add("largest-contentful-paint", [{ startTime: 2000 }]);
    page.fire("pagehide");
    expect(page.report().LCP).toBe(400);
  });

  test("CLS is the largest window of shifts, shifts after input left out", () => {
    const page = play(1, {
      entries: {
        ...supported,
        "layout-shift": [
          // one window: 0.1 + 0.05, under a second apart
          { startTime: 1000, value: 0.1, hadRecentInput: false },
          { startTime: 1500, value: 0.05, hadRecentInput: false },
          // after input: not counted
          { startTime: 1600, value: 0.5, hadRecentInput: true },
          // a gap of more than a second opens a new window: 0.12
          { startTime: 4000, value: 0.12, hadRecentInput: false },
        ],
      },
    });
    page.hide();
    expect(page.report().CLS).toBe(0.15);
  });

  test("INP is the longest interaction while there are few, and skips one per fifty", () => {
    const few = play(1, {
      entries: {
        ...supported,
        event: [
          { interactionId: 1, duration: 80 },
          { interactionId: 1, duration: 120 },
          { interactionId: 2, duration: 300 },
          // not an interaction: a hover
          { interactionId: 0, duration: 900 },
        ],
      },
    });
    few.hide();
    expect(few.report().INP).toBe(300);

    // sixty interactions: the worst one is left out as the outlier
    const many = play(1, {
      entries: { ...supported, event: Array.from({ length: 60 }, (_, i) => ({ interactionId: i + 1, duration: i === 59 ? 2000 : 100 + i })) },
    });
    many.hide();
    expect(many.report().INP).toBe(158);
  });

  test("a page without an interaction reports no INP, and a browser without an observer no metric of it", () => {
    const page = play(1, { navigation: { responseStart: 50 }, entries: { paint: [{ name: "first-contentful-paint", startTime: 90 }] } });
    page.hide();
    expect(page.report()).toEqual({ p: "/blog/hello", d: "desktop", TTFB: 50, FCP: 90 });
  });

  test("a prerendered page is measured from its activation", () => {
    const page = play(1, {
      navigation: { responseStart: 100, activationStart: 3000 },
      entries: { ...supported, paint: [{ name: "first-contentful-paint", startTime: 3200 }] },
    });
    page.hide();
    expect(page.report()).toMatchObject({ TTFB: 0, FCP: 200 });
  });

  test("mobile where the pointer is coarse", () => {
    const page = play(1, { entries: supported }, { coarse: true });
    page.hide();
    expect(page.report().d).toBe("mobile");
  });

  test("a page view the sample leaves out observes nothing and posts nothing", () => {
    const page = play(0.1, { navigation: { responseStart: 50 }, entries: supported }, { random: 0.5 });
    page.hide();
    expect(page.observers).toEqual([]);
    expect(page.posts).toEqual([]);
  });
});

// the document, as renderPage writes it
const shell: ShellParts = {
  start: "<!DOCTYPE html><html><head><title>t</title></head><body><div id=\"root\">",
  head: ["<!DOCTYPE html><html><head><title>t</title>", "</head><body><div id=\"root\">"],
  headNoTitle: ["<!DOCTYPE html><html><head>", "</head><body><div id=\"root\">"],
  endProps: ["</div>", "</body></html>"],
  stateTail: "",
  zeroJsEnd: { plain: "</div></body></html>", islands: "</div></body></html>" },
  scripts: false,
} as unknown as ShellParts;

const route = (module: Partial<PageModule>): Route => ({ pattern: "/", file: "index.tsx", module: { default: () => null, ...module } as PageModule, layouts: [] });

const render = async (module: Partial<PageModule>, extra: Partial<RenderPageOptions>) => {
  const options: RenderPageOptions = {
    dev: false,
    shell,
    security: { needsNonce: true, cspFor: (n) => `script-src 'nonce-${n}'`, apply: (r) => r },
    csrfCookieAttrs: "Path=/",
    runLoader: async () => ({}),
    compose: () => null,
    renderToStream: async () => {
      const body = new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new TextEncoder().encode("<p>page</p>")), c.close()) });
      return Object.assign(body, { allReady: Promise.resolve() }) as never;
    },
    randomToken: () => "n0nce",
    ...extra,
  };
  const res = await renderPage(new Request("http://app.test/"), route(module), {}, 200, options);
  return res.text();
};

describe("every document carries the script, under its nonce", () => {
  test("a page that hydrates and a page that ships no javascript alike", async () => {
    const script = vitalsScript(1);
    for (const hydrate of [true, false]) {
      const html = await render({ hydrate }, { vitals: script });
      expect(html).toContain(`<script nonce="n0nce">${script}</script>`);
      // in the head, where it starts before the page has painted
      expect(html.indexOf(script)).toBeLessThan(html.indexOf("</head>"));
    }
  });

  test("off, no script", async () => {
    const html = await render({}, {});
    expect(html).not.toContain("_vitals");
  });
});

// sites.ts: a document is rendered for the site its request is for. The
// vitals script is the same in every site's documents - the front, not the
// script, files a report under its site - and head.jsonLd is the page's,
// written from the site its head function is told of
describe("a document of one of several sites", () => {
  test("carries the vitals script and the site's own structured data", async () => {
    const script = vitalsScript(1);
    const html = await render(
      {
        head: (_props: unknown, { site }: { site?: { origin: string } }) => ({
          jsonLd: { "@context": "https://schema.org", "@type": "WebSite", url: `${site?.origin}/` },
        }),
      },
      { vitals: script, site: () => ({ id: "react", origin: "https://react.example.com", data: null }) },
    );
    expect(html).toContain(`<script nonce="n0nce">${script}</script>`);
    expect(html).toContain('"url":"https://react.example.com/"');
  });
});
