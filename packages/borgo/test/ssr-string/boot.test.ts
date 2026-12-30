// When the renderer steps aside, and that it says so once: a react it was not compared on, a canary page
// that differs, a parser that is not there, a file the transform cannot take. In each case the page is
// react-dom/server's, never an error.
import { describe, expect, test } from "bun:test";
// @ts-ignore javascript
import { RC_FN, REACT_DOM_VERSION, RX_FN } from "../../src/ssr-string/instructions.generated.js";
import { pageRenderer } from "../../src/ssr-string/index";
import { rendererSwitches, ssrMistake } from "../../src/ssr-string/switches";
import { extractInstructions } from "../../scripts/extract-ssr-instructions";
import { program } from "./run";

describe("the boot check", () => {
  test("on a react it was compared on the renderer is on, on any other it is off; a page is react-dom/server's bytes either way", async () => {
    const r = await program("boot", ["pinned"]);
    expect(r.same).toBe(true);
    expect(r.fellBackSame).toBe(true);
    if (r.pinned) {
      expect(r.state.off).toBeNull();
      // a page it cannot take goes to react-dom/server, and its route is remembered
      expect(Object.keys(r.state.denied)).toEqual(["b.tsx"]);
      // and named once, with its code
      expect(r.lines).toEqual(["borgo: pages/b.tsx is rendered by react-dom/server: the renderer does not take hoisted <title> (tried again in 30 s) [BORGO_E4202]"]);
    } else {
      // the scheduled job on a react newer than the pin: this branch is what it is there to assert
      expect(r.state.off).toContain(`react ${r.react} is not one of the versions it was checked against`);
      expect(r.state.denied).toEqual({});
      expect(r.lines.length).toBe(1);
    }
  });

  test("a boot does not wait for it: the pages asked for while it loads are react-dom/server's, the next ones its own", async () => {
    const r = await program("boot", ["warming"]);
    // and nothing of it is loaded until then
    const l = await program("light", []);
    expect(l).toEqual({ made: 0, afterFirstRender: 0, afterBoot: 1, html: "<p>x</p>" });
    expect(r.same).toBe(true);
    // the first two went to react-dom/server; then its canary page; the third did not
    expect(r.callsAfterFirst).toBe(1);
    expect(r.callsWhileWarming).toBe(2);
    expect(r.callsAfterBoot).toBe(3);
    expect(r.callsAfterThird).toBe(3);
    expect(r.stats.warming).toBe(2);
    expect(r.stats.off).toBeNull();
    expect(r.stats.ready.ms).toBeGreaterThan(0);
    expect(r.stats.routes["a.tsx"]).toEqual({ string: 1, react: 0 });
    expect(r.lines).toEqual([]);
  });

  test("a react outside the pinned versions leaves it off, and the log says so once", async () => {
    const r = await program("boot", ["unpinned"]);
    expect(r.state.off).toContain("react 19.99.0 is not one of the versions it was checked against");
    expect(r.same).toBe(true);
    expect(r.lines.length).toBe(1);
    expect(r.lines[0]).toStartWith("borgo: the string renderer is off for this process (react 19.99.0");
    expect(r.lines[0]).toEndWith("pages render with react-dom/server [BORGO_E4201]");
  });

  test("a canary page that is not react-dom/server's bytes leaves it off", async () => {
    const r = await program("boot", ["canary"]);
    expect(r.state.off).toBe("its canary page differs from react-dom/server's");
    expect(r.same).toBe(true);
    expect(r.lines.length).toBe(1);
  });
});

describe("the static-segment transform", () => {
  test("without its parser it is off, says so once, and pages load as written", async () => {
    const r = await program("boot", ["no-parser"]);
    expect(r.before).toBeNull();
    expect(r.first).toStartWith("its parser could not be loaded: Cannot find native binding");
    expect(r.second).toBe(r.first);
    expect(r.html2).toBe("<p>as written too</p>");
    expect(r.lines.length).toBe(1);
    expect(r.lines[0]).toStartWith("borgo: the static-segment transform is off for this process (its parser could not be loaded");
    expect(r.html).toBe("<p>as written</p>");
    // the renderer itself does not need the parser
    expect(r.state.off).toBeNull();
  });

  test("what it made of a file is kept: a second boot parses only the file that changed", async () => {
    const { rmSync } = await import("node:fs");
    const { GEN } = await import("./engine");
    const cache = GEN + "cache/kept/ssr-segments.json";
    rmSync(GEN + "cache", { recursive: true, force: true });
    const w = await program("boot", ["cache-write", cache]);
    expect(w.off).toBeNull();
    expect(w.totals).toMatchObject({ files: 2, changed: 2, cached: 0, failed: 0 });
    expect(w.kept).toBe('<p class="k">kept <!-- -->3<b>static</b></p>');
    expect(w.edited).toBe("<p>before the edit</p>");
    const r = await program("boot", ["cache-read", cache]);
    // the kept file came from the cache and loaded no parser; the edited one was parsed again
    expect(r.loadsAfterKept).toBe(0);
    expect(r.loads).toBe(1);
    expect(r.totals).toMatchObject({ files: 2, changed: 2, cached: 1, failed: 0 });
    expect(r.keptIsSegment).toBe(true);
    expect(r.kept).toBe(w.kept);
    expect(r.edited).toBe("<p>after the edit</p>");
    // and a third, with nothing edited, loads none at all
    const t = await program("boot", ["cache-read", cache]);
    expect(t.loads).toBe(0);
    expect(t.totals).toMatchObject({ files: 2, cached: 2 });
    expect(t.edited).toBe("<p>after the edit</p>");
    expect(r.lines.concat(w.lines, t.lines)).toEqual([]);
  });

  test("a boot without a cache loads the files as written, and transforms them afterwards for the next one", async () => {
    const { rmSync } = await import("node:fs");
    const { GEN } = await import("./engine");
    const cache = GEN + "cache/later/ssr-segments.json";
    rmSync(GEN + "cache", { recursive: true, force: true });
    const first = await program("boot", ["cache-write", cache, "later"]);
    // as written while the boot lasted: no parser loaded, an element where a segment would be; the same page
    expect(first.loadsAtRender).toBe(0);
    expect(first.keptAtRender).toBe("string");
    expect(first.kept).toBe('<p class="k">kept <!-- -->3<b>static</b></p>');
    expect(first.totals).toMatchObject({ files: 2, later: 2, cached: 0, changed: 0, failed: 0 });
    // and then transformed, once the boot was over
    expect(first.loads).toBe(1);
    const second = await program("boot", ["cache-read", cache, "later"]);
    expect(second.totals).toMatchObject({ files: 2, cached: 1, later: 1 });
    expect(second.keptIsSegment).toBe(true);
    expect(second.kept).toBe(first.kept);
    expect(second.edited).toBe("<p>after the edit</p>");
    const third = await program("boot", ["cache-read", cache, "later"]);
    expect(third.totals).toMatchObject({ files: 2, cached: 2, later: 0 });
    expect(third.loads).toBe(0);
    expect(first.lines.concat(second.lines, third.lines)).toEqual([]);
  });

  test("a build leaves the cache full: the boot after it parses nothing", async () => {
    const { rmSync } = await import("node:fs");
    const { GEN } = await import("./engine");
    rmSync(GEN + "prewarm", { recursive: true, force: true });
    const r = await program("boot", ["prewarm"]);
    expect(r.off).toBeNull();
    expect(r.first).toEqual({ files: 2, parsed: 2 });
    expect(r.again).toEqual({ files: 2, parsed: 0 });
    expect(r.loads).toBe(0);
    expect(r.totals).toMatchObject({ files: 1, cached: 1, changed: 1 });
    expect(r.isSegment).toBe(true);
  });

  test("a file it throws on is loaded as written, the next one is transformed", async () => {
    const r = await program("boot", ["bad-file"]);
    expect(r.off).toBeNull();
    expect(r.lines).toEqual([]);
    expect(r.a).toBe("<p>TRIPWIRE</p>");
    expect(r.b).toBe("<p>fine</p>");
    expect(r.aIsElement).toBe(true);
    expect(r.bIsSegment).toBe(true);
  });
});

test("the instruction scripts are the installed react-dom's own", () => {
  const x = extractInstructions();
  expect(REACT_DOM_VERSION).toBe(x.version);
  expect(RC_FN).toBe(x.RC_FN);
  expect(RX_FN).toBe(x.RX_FN);
});

describe("the switches", () => {
  test("the renderer is opt-in: react-dom/server with nothing set, borgo's own with BORGO_SSR=borgo", () => {
    expect(rendererSwitches({ NODE_ENV: "production" }).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "" }).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "react" }).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "borgo" }).renderer).toBe("string");
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "borgo" }).hydrated).toBe(true);
    expect(rendererSwitches({ NODE_ENV: "production" }).hydrated).toBe(false);
    // a value that names no renderer is refused at boot (below); here it is never borgo's
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "string" }).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "string", BORGO_ENGINE: "2" }).renderer).toBe("react");
    // and so under borgo dev, a test runner, a start without NODE_ENV
    expect(rendererSwitches({}).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "development" }).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "development", BORGO_SSR: "borgo" })).toMatchObject({ renderer: "string", hydrated: true });
    expect(rendererSwitches({ NODE_ENV: "test" }).renderer).toBe("react");
  });

  test("BORGO_SSR is borgo, react or unset: anything else is refused with its code, not guessed", () => {
    expect(ssrMistake({})).toBeNull();
    expect(ssrMistake({ BORGO_SSR: "" })).toBeNull();
    expect(ssrMistake({ BORGO_SSR: "borgo" })).toBeNull();
    expect(ssrMistake({ BORGO_SSR: "react" })).toBeNull();
    for (const value of ["string", "Borgo", "1", "true", "react "]) {
      const said = ssrMistake({ BORGO_SSR: value })!;
      expect(said).toContain(JSON.stringify(value));
      expect(said).toContain("BORGO_SSR=borgo");
      expect(said).toEndWith("[BORGO_E2004]");
    }
  });

  test("with nothing set no renderer of borgo's is made: what draws a page is react-dom/server's own function", () => {
    const React = require("react");
    const ReactDOM = require("react-dom");
    const reactDom = (async () => new ReadableStream()) as never;
    const made = (env: Record<string, string>) => {
      const kept = { ...process.env };
      for (const name of ["NODE_ENV", "BORGO_SSR", "BORGO_SSR_STATIC", "BORGO_SSR_STATS", "BORGO_ENGINE"]) delete process.env[name];
      Object.assign(process.env, env);
      try {
        return pageRenderer(React, ReactDOM, reactDom) as unknown as { state?: unknown; note?: unknown };
      } finally {
        for (const name of Object.keys(process.env)) if (!(name in kept)) delete process.env[name];
        Object.assign(process.env, kept);
      }
    };
    // the function itself: nothing in front of it, nothing counted, nothing to load
    expect(made({ NODE_ENV: "production" })).toBe(reactDom);
    expect(made({ NODE_ENV: "production", BORGO_SSR: "react" })).toBe(reactDom);
    expect(made({ NODE_ENV: "production", BORGO_SSR: "react", BORGO_ENGINE: "2" })).toBe(reactDom);
    expect(made({ NODE_ENV: "production", BORGO_SSR_STATS: "/tmp/never", BORGO_SSR_STATIC: "1" })).toBe(reactDom);
    // asked for, it is borgo's renderer in front of that function
    const own = made({ NODE_ENV: "production", BORGO_SSR: "borgo" });
    expect(own).not.toBe(reactDom);
    expect(typeof own.state).toBe("function");
    // and the engine's variable alone brings it too, for the server pages (server.ts gives it no other page)
    expect(made({ NODE_ENV: "production", BORGO_ENGINE: "2" })).not.toBe(reactDom);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "2" }).hydrated).toBe(false);
  });

  test("the transform is asked for, and is on only with the renderer", () => {
    expect(rendererSwitches({ NODE_ENV: "production" }).staticSegments).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR_STATIC: "1" }).staticSegments).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "borgo", BORGO_SSR_STATIC: "1" }).staticSegments).toBe(true);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "borgo", BORGO_SSR_STATIC: "0" }).staticSegments).toBe(false);
    // the engine's variable brings the renderer for server pages, not the transform over every module
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "2", BORGO_SSR_STATIC: "1" }).staticSegments).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "react", BORGO_SSR_STATIC: "1" }).staticSegments).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "development", BORGO_SSR: "borgo", BORGO_SSR_STATIC: "1" }).staticSegments).toBe(false);
  });

  test("a build fills the transform's cache when the transform is asked for, whatever its NODE_ENV", () => {
    expect(rendererSwitches({}).prewarm).toBe(false);
    expect(rendererSwitches({ BORGO_SSR_STATIC: "1" }).prewarm).toBe(false);
    expect(rendererSwitches({ BORGO_SSR: "borgo", BORGO_SSR_STATIC: "1" }).prewarm).toBe(true);
    expect(rendererSwitches({ NODE_ENV: "development", BORGO_SSR: "borgo", BORGO_SSR_STATIC: "1" }).prewarm).toBe(true);
    expect(rendererSwitches({ BORGO_SSR: "react", BORGO_SSR_STATIC: "1" }).prewarm).toBe(false);
  });

  test("BORGO_ENGINE=2 asks for server pages, and brings the renderer for them unless BORGO_SSR=react: at start, and at any build", () => {
    expect(rendererSwitches({ NODE_ENV: "production" }).islandScope).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "2" }).islandScope).toBe(true);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "2" }).renderer).toBe("string");
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "2", BORGO_SSR: "borgo" }).islandScope).toBe(true);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "1" }).islandScope).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "2", BORGO_SSR: "react" }).islandScope).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "development", BORGO_ENGINE: "2" }).islandScope).toBe(true);
    // in dev, and in an export, no page is another renderer's than the rest: the first waits for it
    // (borgo dev says so, and no NODE_ENV: a server may have any)
    expect([{ BORGO_DEV: "1" }, {}, { NODE_ENV: "staging" }, { NODE_ENV: "production", BORGO_STATIC: "1" }].map((env) => rendererSwitches({ BORGO_SSR: "borgo", ...env }).waits)).toEqual([true, false, false, true]);
    // a navigation by data is a build's
    expect(rendererSwitches({ NODE_ENV: "development", BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" }).navigation).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" }).navigation).toBe(true);
    expect(rendererSwitches({}).islandScopeBuild).toBe(false);
    expect(rendererSwitches({ BORGO_ENGINE: "2" }).islandScopeBuild).toBe(true);
  });

  test("the stats file is named by BORGO_SSR_STATS", () => {
    expect(rendererSwitches({ BORGO_SSR_STATS: "/tmp/x" }).statsPrefix).toBe("/tmp/x");
    expect(rendererSwitches({}).statsPrefix).toBeUndefined();
  });
});
