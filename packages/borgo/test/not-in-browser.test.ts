import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notInBrowser, notRunLine, warnNotRun } from "../src/not-in-browser";

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});
type Files = Record<string, string>;
async function asked(files: Files, { engine2 = true, sent = [] as string[], roots = ["pages/index.tsx"], page = "index.tsx" } = {}) {
  dir = mkdtempSync(join(tmpdir(), "borgo-still-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return notInBrowser(dir, [{ file: page, roots }], () => sent, engine2);
}
const said = async (files: Files, options?: Parameters<typeof asked>[1]) => (await asked(files, options)).map((one) => `${one.file}:${one.line}:${one.column} ${one.component} ${one.what}`).sort();
const page = (text: string) => ({ "pages/index.tsx": text });

describe("what is told", () => {
  test("a state hook, an effect and a handler of the page itself, each at its line", async () => {
    expect(
      await said(page('import { useEffect, useState } from "react";\nexport const hydrate = false;\nexport default function Home() {\n  const [n, setN] = useState(0);\n  useEffect(() => {}, []);\n  return <button onClick={() => setN(n + 1)}>{n}</button>;\n}\n')),
    ).toEqual(["pages/index.tsx:4:21 Home useState()", "pages/index.tsx:5:3 Home useEffect()", "pages/index.tsx:6:18 Home onClick on <button>"]);
  });

  test("in a component of another file, through a barrel, a memo, a lazy import and a hook of the app's own", async () => {
    expect(
      await said({
        ...page('import { lazy } from "react";\nimport { Card } from "../ui";\nconst Late = lazy(() => import("../late"));\nexport default () => <Card><Late /></Card>;\n'),
        "ui/index.ts": 'export * from "./card";\nexport { Never } from "./never";\n',
        "ui/card.tsx": 'import * as React from "react";\nimport { useOpen } from "./use-open";\nexport const Card = React.memo(function Inner({ children }) {\n  const [open] = useOpen();\n  React.useEffect(() => {});\n  return <div>{open && children}</div>;\n});\n',
        "ui/use-open.ts": 'import { useState as state } from "react";\nexport function useOpen() {\n  return state(false);\n}\n',
        "ui/never.tsx": 'import { useState } from "react";\nexport const Never = () => { const s = useState(0); return <i>{s[0]}</i>; };\n',
        "late.tsx": 'function save() {}\nexport default function Late() {\n  return <form onSubmit={save}><input onChange={save} /></form>;\n}\n',
      }),
    ).toEqual(["late.tsx:3:16 Late onSubmit on <form>", "late.tsx:3:39 Late onChange on <input>", "ui/card.tsx:5:3 Inner useEffect()", "ui/use-open.ts:3:10 useOpen useState()"]);
  });

  test("in a layout, a function imported or made with useCallback, and useMutation", async () => {
    expect(
      await said(
        {
          ...page("export default () => <p>x</p>;\n"),
          "pages/_layout.tsx": 'import { useCallback } from "react";\nimport { useMutation } from "borgo-framework/mutation";\nimport { leave } from "../lib/leave";\nexport default function Frame({ children }) {\n  const go = useCallback(() => {}, []);\n  const m = useMutation("POST /api/x");\n  return <body onLoad={leave}><a onClick={go}>{children}</a></body>;\n}\n',
          "lib/leave.ts": "export const leave = () => {};\n",
        },
        { roots: ["pages/index.tsx", "pages/_layout.tsx"] },
      ),
    ).toEqual(["pages/_layout.tsx:6:13 Frame useMutation()", "pages/_layout.tsx:7:16 Frame onLoad on <body>", "pages/_layout.tsx:7:34 Frame onClick on <a>"]);
  });

  test("with the default engine a \"use client\" component as well, for which that engine does nothing", async () => {
    const files = { ...page('import { Counter } from "../counter";\nexport default () => <Counter />;\n'), "counter.tsx": '"use client";\nimport { useState } from "react";\nexport function Counter() {\n  const [n, set] = useState(0);\n  return <button onClick={() => set(n + 1)}>{n}</button>;\n}\n' };
    const found = await asked(files, { engine2: false });
    expect(found.map((one) => [one.what, one.client])).toEqual([["useState()", true], ["onClick on <button>", true]]);
    expect(notRunLine(found[0]!, false)).toContain("--intarsio");
    rmSync(dir, { recursive: true, force: true });
    expect(await said(files)).toEqual([]);
  });
});

describe("no false alarm", () => {
  const quiet: Record<string, Files> = {
    "hooks a server draws with": page('import { createContext, use, useCallback, useContext, useDebugValue, useDeferredValue, useId, useMemo, useRef } from "react";\nconst C = createContext(0);\nexport default function Home() {\n  useDebugValue(1);\n  const all = [use(C), useContext(C), useId(), useMemo(() => 1, []), useRef(0), useDeferredValue(1), useCallback(() => {}, [])];\n  return <p>{all.length}</p>;\n}\n'),
    "a value drawn once, whose setter nobody takes": page('import { useState } from "react";\nexport default function Home() {\n  const [at] = useState(() => Date.now());\n  return <p>{at}</p>;\n}\n'),
    "a function given to a component, which is another error": { ...page('import { Counter } from "../counter";\nexport default () => <Counter onClick={() => {}} />;\n'), "counter.tsx": '"use client";\nexport const Counter = (p) => <button onClick={p.onClick}>x</button>;\n' },
    "a handler that is only passed on, and may be nothing": { ...page('import { Button } from "../button";\nexport default () => <Button>go</Button>;\n'), "button.tsx": "export function Button({ onClick, children, ...rest }) {\n  return <button onClick={onClick} onFocus={rest.onFocus} onBlur={undefined} {...rest}>{children}</button>;\n}\n" },
    "a hook of that name that is not React's": page('import { useState } from "../lib";\nexport default function Home() {\n  const useEffect = (f) => f;\n  useEffect(() => {});\n  return <p>{useState(1)}</p>;\n}\n'),
    "what nobody on the page uses": { ...page('import { A } from "../ui";\nexport default () => <A />;\n'), "ui.tsx": 'import { useState } from "react";\nexport const A = () => <a>a</a>;\nexport const B = () => { const s = useState(0); return <b>{s[0]}</b>; };\n' },
    "what the loader does, and a type": page('import type { useState } from "react";\nimport { useEffect } from "react";\nfunction inTheBrowser() { useEffect(() => {}); }\nexport async function loader() { return { inTheBrowser }; }\nexport default (p: { on: typeof useState }) => <p>x</p>;\n'),
    "a word in a string": page('export default () => <p title="onClick={() => useState()}">useEffect(() => {{}})</p>;\n'.replace("{{}}", "")),
    "a file the bundler refuses by itself": page("export default () => <p>;\n"),
  };
  for (const [what, files] of Object.entries(quiet)) test(what, async () => expect(await said(files)).toEqual([]));

  test("a component that also runs in the browser: of a page that hydrates, of an island, of a client component", async () => {
    const counter = 'import { useState } from "react";\nexport function Counter() {\n  const [n, set] = useState(0);\n  return <button onClick={() => set(n + 1)}>{n}</button>;\n}\n';
    const uses = 'import { Counter } from "../counter";\nexport default () => <Counter />;\n';
    for (const sent of ["pages/app.tsx", "islands/one.tsx"]) {
      expect(await said({ ...page(uses), [sent]: uses, "counter.tsx": counter }, { sent: [sent] })).toEqual([]);
      rmSync(dir, { recursive: true, force: true });
    }
    expect(await said({ ...page('import { Counter } from "../counter";\nimport { Box } from "../box";\nexport default () => <><Counter /><Box /></>;\n'), "counter.tsx": counter, "box.tsx": '"use client";\nimport { Counter } from "./counter";\nexport const Box = () => <Counter />;\n' })).toEqual([]);
  });

  test("a package's own components are its author's", async () => {
    expect(await said({ ...page('import { Tabs } from "tabs";\nexport default () => <Tabs />;\n'), "node_modules/tabs/package.json": '{"name":"tabs","main":"index.js"}', "node_modules/tabs/index.js": 'import { useState } from "react";\nexport const Tabs = () => { const s = useState(0); return s[0]; };\n' })).toEqual([]);
  });
});

test("the line says the place, the reason and the remedy, for each kind of page, and a long list is cut", async () => {
  const one = { file: "ui/card.tsx", line: 3, column: 5, component: "Card", what: "useState()", pages: ["index.tsx"], client: false };
  expect(notRunLine(one, true)).toBe('ui/card.tsx:3:5 Card calls useState(), and it never runs: pages/index.tsx says hydrate = false, so the browser is sent no code of it - move it to a file that begins with "use client", or let the page hydrate (delete hydrate = false) [BORGO_E4180]');
  expect(notRunLine({ ...one, file: "pages/index.tsx", what: "onClick on <button>" }, false)).toBe("pages/index.tsx:3:5 Card has onClick on <button>, and it never runs: this page says hydrate = false, so the browser is sent no code of it - make that part an island (islands/), or let the page hydrate (delete hydrate = false) [BORGO_E4180]");
  expect(notRunLine({ ...one, file: "pages/_500.tsx", pages: ["_500.tsx"] }, true)).toContain("the error page is never hydrated, so the browser is sent no code of it - an <a> or a <form> does it with no script");
  expect(notRunLine({ ...one, pages: ["a.tsx", "b.tsx"] }, true)).toContain("pages/a.tsx and pages/b.tsx say hydrate = false");
  expect(notRunLine({ ...one, pages: ["a.tsx", "b.tsx", "c.tsx"] }, true)).toContain("pages/a.tsx and 2 more pages say hydrate = false");
  const heard: string[] = [];
  const warn = spyOn(console, "warn").mockImplementation((line: string) => void heard.push(line));
  warnNotRun(Array.from({ length: 13 }, () => one), true);
  warn.mockRestore();
  expect([heard.length, heard.at(-1)!.includes("and 3 more [BORGO_E4180]")]).toEqual([11, true]);
});
