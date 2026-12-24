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
      expect(r.lines).toEqual([]);
    } else {
      // the scheduled job on a react newer than the pin: this branch is what it is there to assert
      expect(r.state.off).toContain(`react ${r.react} is not one of the versions it was checked against`);
      expect(r.state.denied).toEqual({});
      expect(r.lines.length).toBe(1);
    }
  });

  test("a react outside the pinned versions leaves it off, and the log says so once", async () => {
    const r = await program("boot", ["unpinned"]);
    expect(r.state.off).toContain("react 19.99.0 is not one of the versions it was checked against");
    expect(r.same).toBe(true);
    expect(r.lines.length).toBe(1);
    expect(r.lines[0]).toStartWith("borgo: the string renderer is off for this process (react 19.99.0");
    expect(r.lines[0]).toEndWith("pages render with react-dom/server");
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
    expect(r.first).toStartWith("its parser could not be loaded: Cannot find native binding");
    expect(r.second).toBe(r.first);
    expect(r.lines.length).toBe(1);
    expect(r.lines[0]).toStartWith("borgo: the static-segment transform is off for this process (its parser could not be loaded");
    expect(r.html).toBe("<p>as written</p>");
    // the renderer itself does not need the parser
    expect(r.state.off).toBeNull();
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
  test("the renderer is react-dom/server unless asked for, and only beside react's production build", () => {
    expect(rendererSwitches({}).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "production" }).renderer).toBe("react");
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "string" }).renderer).toBe("string");
    expect(rendererSwitches({ NODE_ENV: "development", BORGO_SSR: "string" }).renderer).toBe("react");
    expect(rendererSwitches({ BORGO_SSR: "string" }).renderer).toBe("react");
  });

  test("the transform is on only with the renderer", () => {
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "string", BORGO_SSR_STATIC: "1" }).staticSegments).toBe(true);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR_STATIC: "1" }).staticSegments).toBe(false);
    expect(rendererSwitches({ NODE_ENV: "production", BORGO_SSR: "string" }).staticSegments).toBe(false);
  });

  test("the stats file is named by BORGO_SSR_STATS", () => {
    expect(rendererSwitches({ BORGO_SSR_STATS: "/tmp/x" }).statsPrefix).toBe("/tmp/x");
    expect(rendererSwitches({}).statsPrefix).toBeUndefined();
  });
});
