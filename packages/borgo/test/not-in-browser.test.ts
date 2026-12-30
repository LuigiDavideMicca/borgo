import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { disk, notInBrowser, notRunLine, warnNotRun, type Disk } from "../src/not-in-browser";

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

describe("a class, and React taken apart", () => {
  test("a class component: its state, its life in the browser, its methods as handlers", async () => {
    expect(
      await said(page('import React, { Component } from "react";\nclass Count extends Component {\n  state = { n: 0 };\n  add = () => this.setState({ n: 1 });\n  componentDidMount() { this.add(); }\n  render() { return <button onClick={this.add} onBlur={this.props.onBlur}>{this.state.n}</button>; }\n}\nclass Other extends React.PureComponent {\n  go() {}\n  render() { return <a onClick={this.go.bind(this)}>x</a>; }\n}\nclass Plain { componentDidMount() {} }\nexport default () => <Count><Other />{String(new Plain())}</Count>;\n')),
    ).toEqual(["pages/index.tsx:10:24 Other onClick on <a>", "pages/index.tsx:4:15 Count setState()", "pages/index.tsx:5:3 Count componentDidMount()", "pages/index.tsx:6:29 Count onClick on <button>"]);
  });
  test("const { useEffect } = React, const useState = React.useState", async () => {
    expect(await said(page('import React from "react";\nconst { useEffect: later, useMemo } = React;\nconst useState = React.useState;\nexport default function Home() {\n  later(() => {});\n  const [a, b] = useState(useMemo(() => 1, []));\n  return <p>{a}{String(b)}</p>;\n}\n'))).toEqual(["pages/index.tsx:5:3 Home useEffect()", "pages/index.tsx:6:18 Home useState()"]);
  });
  test("what only a handler or an effect would draw is told with them, not beside them", async () => {
    expect(await said({ ...page('import { useEffect } from "react";\nimport { Late } from "../late";\nconst show = (what) => what;\nexport default () => { useEffect(() => void show(<Late />)); return <a onClick={() => show(<Late />)}>x</a>; };\n'), "late.tsx": "export const Late = () => <a onClick={() => {}} />;\n" })).toEqual(["pages/index.tsx:4:24 index useEffect()", "pages/index.tsx:4:72 index onClick on <a>"]);
  });
  test("a member of an object or of a namespace, where that one is drawn", async () => {
    const files = (tag: string) => ({ ...page(`import * as All from "../ui";\nimport { UI, Menu } from "../ui";\nexport default () => <><${tag} />{String([All, UI, Menu])}</>;\n`), "ui.tsx": 'import { Dead } from "./dead";\nexport { Dead };\nexport const Fine = () => <i />;\nexport const UI = { Dead, Fine };\nexport function Menu() { return <i />; }\nMenu.Dead = Dead;\nMenu.Fine = Fine;\n', "dead.tsx": "export const Dead = () => <a onClick={() => {}} />;\n" });
    for (const [tag, n] of [["All.Dead", 1], ["UI.Dead", 1], ["Menu.Dead", 1], ["All.UI.Fine", 0], ["All.Fine", 0], ["UI.Fine", 0], ["Menu.Fine", 0], ["Menu", 0]] as const) {
      expect([tag, (await said(files(tag))).length]).toEqual([tag, n]);
      rmSync(dir, { recursive: true, force: true });
    }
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
    "a value drawn once, taken by its place": page('import { useState } from "react";\nexport default () => <p>{useState(() => 1)[0]}</p>;\n'),
    "a handler of another file that is no function, or that nobody can say is one": { ...page('import { track, later } from "../track";\nimport { sent } from "sent";\nexport default () => <a onClick={track} onBlur={later} onFocus={sent}>x</a>;\n'), "track.ts": 'export const track = undefined;\nexport const later = globalThis.window ? () => {} : undefined;\n' },
    "a name that is another one in the function that uses it": { ...page('import { Late } from "../late";\nexport default ({ Late: Shown }) => { const all = [Shown].map((Late) => <Late />); return <p>{all}</p>; };\n'), "late.tsx": "export const Late = () => <a onClick={() => {}} />;\n" },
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

  describe("what the browser gets by a road that is read less easily", () => {
    const button = 'import { useState } from "react";\nexport function Btn() {\n  const [n, set] = useState(0);\n  return <button onClick={() => set(n + 1)}>{n}</button>;\n}\n';
    const roads: Record<string, [string, Files]> = {
      "lazy with a then": ["pages/app.tsx", { "pages/app.tsx": 'import { lazy } from "react";\nconst L = lazy(() => import("../btn").then((m) => ({ default: m.Btn })));\nexport default () => <L />;\n' }],
      "import() in an effect": ["pages/app.tsx", { "pages/app.tsx": 'import { useEffect } from "react";\nexport default () => { useEffect(() => void import("../btn").then(({ Btn }) => Btn), []); return null; };\n' }],
      "a member set on a component": ["pages/app.tsx", { "pages/app.tsx": 'import { Menu } from "../menu";\nexport default () => <Menu.Btn />;\n', "menu.tsx": 'import { Btn } from "./btn";\nexport function Menu() { return <i />; }\nMenu.Btn = Btn;\n' }],
      "a registry filled by a statement": ["pages/app.tsx", { "pages/app.tsx": 'import { all } from "../all";\nexport default () => { const B = all.get("btn"); return <B />; };\n', "all.ts": 'import { Btn } from "./btn";\nexport const all = new Map();\nall.set("btn", Btn);\n' }],
      "a registry another file fills": ["pages/app.tsx", { "pages/app.tsx": 'import "../fill";\nimport { all } from "../all";\nexport default () => { const B = all.btn; return <B />; };\n', "all.ts": "export const all = {};\n", "fill.ts": 'import { all } from "./all";\nimport { Btn } from "./btn";\nall.btn = Btn;\n' }],
      "an island of an adapter": ["islands/C.svelte", { "islands/C.svelte": '<script>\n  import { Btn } from "../btn";\n</script>\n' }],
      "a Markdown file with components": ["pages/app.tsx", { "pages/app.tsx": 'import Text from "../text.mdx";\nexport default () => <Text />;\n', "text.mdx": 'import { Btn } from "./btn"\n\n<Btn />\n' }],
    };
    for (const [what, [sent, files]] of Object.entries(roads))
      test(what, async () => {
        const all = { ...page('import { Btn } from "../btn";\nexport default () => <Btn />;\n'), "btn.tsx": button, ...files };
        expect(await said(all)).toHaveLength(2);
        rmSync(dir, { recursive: true, force: true });
        expect(await said(all, { sent: [sent] })).toEqual([]);
      });
  });

  test("a package's own components are its author's", async () => {
    expect(await said({ ...page('import { Tabs } from "tabs";\nexport default () => <Tabs />;\n'), "node_modules/tabs/package.json": '{"name":"tabs","main":"index.js"}', "node_modules/tabs/index.js": 'import { useState } from "react";\nexport const Tabs = () => { const s = useState(0); return s[0]; };\n' })).toEqual([]);
  });
});

describe("what it costs", () => {
  // counted, not timed: the same on a slow machine
  const app = (pages: number, parts: number) => {
    const files: Files = { "ui/index.ts": [...Array(parts).keys()].map((n) => `export * from "./c${n}";`).join("\n") };
    // each takes the one before through the barrel, which leads back to it: a cycle of `export *`
    for (let n = 0; n < parts; n++) files[`ui/c${n}.tsx`] = `import { C${n ? n - 1 : 0} as Before } from "./index";\nexport * from "./index";\nexport function C${n}() { return <a onClick={() => {}}>${n ? "<Before />" : ""}</a>; }\n`;
    for (let n = 0; n < pages; n++) files[`pages/p${n}.tsx`] = `import { C${n % parts}, C${parts - 1} as Last } from "../ui";\nexport default () => <><C${n % parts} /><Last /></>;\n`;
    return { files, drawn: [...Array(pages).keys()].map((n) => ({ file: `p${n}.tsx`, roots: [`pages/p${n}.tsx`] })) };
  };
  const counted = () => {
    const did = { read: [] as string[], resolve: [] as string[], stat: [] as string[] };
    const on: Disk = {
      stat: (path) => (did.stat.push(path), disk.stat(path)),
      read: (file) => (did.read.push(file), disk.read(file)),
      readAhead: (file) => (did.read.push(file), disk.readAhead(file)),
      resolve: (request, from) => (did.resolve.push(`${from} ${request}`), disk.resolve(request, from)),
    };
    return { did, on };
  };
  test("each file is read once and each import looked for once, however many pages take them through a barrel; a save asks again for what changed alone", async () => {
    const { files, drawn } = app(40, 12);
    await asked(files, { sent: [] });
    const once = async () => {
      const { did, on } = counted();
      const found = await notInBrowser(dir, drawn, () => [], true, on);
      for (const all of Object.values(did)) expect(all.length).toBe(new Set(all).size);
      return { found: found.length, read: did.read.length, resolve: did.resolve.length };
    };
    // 12 files from the barrel; "./index" from ui/ and "../ui" from pages/
    expect(await once()).toEqual({ found: 12, read: Object.keys(files).length, resolve: 12 + 2 });
    expect(await once()).toEqual({ found: 12, read: 0, resolve: 0 });
    writeFileSync(join(dir, "ui/c3.tsx"), "export const C3 = () => <a>quiet now</a>;\n");
    expect(await once()).toEqual({ found: 11, read: 1, resolve: 0 });
  });
  test("a file that comes or goes is seen at the next save", async () => {
    const drawn = [{ file: "index.tsx", roots: ["pages/index.tsx"] }];
    const lines = async () => (await notInBrowser(dir, drawn, () => [], true)).map((one) => one.file);
    expect(await asked(page('import { A } from "../ui/a";\nexport default () => <A />;\n'))).toEqual([]);
    mkdirSync(join(dir, "ui/a"), { recursive: true });
    const dead = "export const A = () => <a onClick={() => {}} />;\n";
    writeFileSync(join(dir, "ui/a/index.tsx"), dead);
    expect(await lines()).toEqual(["ui/a/index.tsx"]);
    rmSync(join(dir, "ui/a"), { recursive: true });
    expect(await lines()).toEqual([]);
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
  // borgo dev, save after save: what is new, also when the line moved or when it was mended for a while
  heard.length = 0;
  const other = { ...one, what: "useEffect()" };
  const again = spyOn(console, "warn").mockImplementation((line: string) => void heard.push(line));
  for (const found of [[one], [{ ...one, line: 9 }], [one, other], [other], [one, other]]) warnNotRun(found, true, true);
  again.mockRestore();
  expect(heard.map((line) => /calls (\w+)/.exec(line)![1])).toEqual(["useEffect", "useState"]);
});
