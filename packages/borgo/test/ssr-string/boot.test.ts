// When the renderer steps aside, and that it says so once: a react it was not compared on, a canary page
// that differs, a parser that is not there, a file the transform cannot take. In each case the page is
// react-dom/server's, never an error.
import { describe, expect, test } from "bun:test";
// @ts-ignore javascript
import { RC_FN, REACT_DOM_VERSION, RX_FN } from "../../src/ssr-string/instructions.generated.js";
import { rendererSwitches } from "../../src/ssr-string/switches";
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
      expect(r.lines).toEqual(["borgo: pages/b.tsx is rendered by react-dom/server: the renderer does not take hoisted <title> (tried again in 30 s) [BORGO_E9002]"]);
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
    expect(r.lines[0]).toEndWith("pages render with react-dom/server [BORGO_E9001]");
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
  test("the renderer is borgo's own beside react's production build, and react-dom/server when asked for or anywhere else", () => {
    expect(rendererSwitches({ NODE_ENV: "production" }).renderer).toBe("string");
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "string" }).renderer).toBe("string");
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "react" }).renderer).toBe("react");
    // borgo dev, a test runner, a start without NODE_ENV: react's development build, which the renderer is not compared with
    expect(rendererSwitches({}).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "development" }).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "development", BORGO_SSR: "string" }).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "test" }).renderer).toBe("react");
  });

  test("the transform is asked for, and is on only with the renderer", () => {
    expect(rendererSwitches({ NODE_ENV: "production" }).staticSegments).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR_STATIC: "1" }).staticSegments).toBe(true);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR_STATIC: "0" }).staticSegments).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "react", BORGO_SSR_STATIC: "1" }).staticSegments).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "development", BORGO_SSR_STATIC: "1" }).staticSegments).toBe(false);
  });

  test("a build fills the transform's cache when the transform is asked for, whatever its NODE_ENV", () => {
    expect(rendererSwitches({}).prewarm).toBe(false);
    expect(rendererSwitches({ BORGO_SSR_STATIC: "1" }).prewarm).toBe(true);
    expect(rendererSwitches({ NODE_ENV: "development", BORGO_SSR_STATIC: "1" }).prewarm).toBe(true);
    expect(rendererSwitches({ BORGO_SSR: "react", BORGO_SSR_STATIC: "1" }).prewarm).toBe(false);
  });

  test("BORGO_ENGINE=2 asks for server pages: with the renderer at start, and at any build", () => {
    expect(rendererSwitches({ NODE_ENV: "production" }).islandScope).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "2" }).islandScope).toBe(true);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "1" }).islandScope).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_ENGINE: "2", BORGO_SSR: "react" }).islandScope).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "development", BORGO_ENGINE: "2" }).islandScope).toBe(false);
    expect(rendererSwitches({}).islandScopeBuild).toBe(false);
    expect(rendererSwitches({ BORGO_ENGINE: "2" }).islandScopeBuild).toBe(true);
  });

  test("the stats file is named by BORGO_SSR_STATS", () => {
    expect(rendererSwitches({ BORGO_SSR_STATS: "/tmp/x" }).statsPrefix).toBe("/tmp/x");
    expect(rendererSwitches({}).statsPrefix).toBeUndefined();
  });
});
