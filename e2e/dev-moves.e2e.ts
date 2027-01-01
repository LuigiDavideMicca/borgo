import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { startDev, type DevSession } from "./dev-session";

// Edits that change what a file imports. The bundler then cuts the files of
// React, of borgo and of a package two pages share another way, and a page
// that took the new ones beside those it runs has two Reacts. So after every
// save, and after every save taken back, the page that was open must be the
// page a new tab loads, with one of each and nothing said in its console
let dev: DevSession;
test.beforeAll(async () => {
  test.setTimeout(240_000);
  dev = await startDev("dev-frames", {}, (dir) => {
    const put = (file: string, text: string) => (mkdirSync(join(dir, file, ".."), { recursive: true }), writeFileSync(join(dir, file), text));
    // packages that count how many times they ran in a page
    const lib = (name: string, body: string) => {
      put(`node_modules/${name}/package.json`, JSON.stringify({ name, version: "1.0.0", type: "module", exports: { ".": "./index.js", "./b": "./b.js" } }));
      put(`node_modules/${name}/index.js`, `import { counted } from "./b.js";\ncounted("${name}");\n${body}`);
      put(`node_modules/${name}/b.js`, `export const counted = (n) => ((globalThis.__ran ??= {})[n] = (globalThis.__ran[n] ?? 0) + 1);\ncounted("${name}/b");\nexport const deep = "deep";\n`);
    };
    lib("acme-ctx", `import { createContext, useContext } from "react";\nconst C = createContext("none");\nexport const Give = C.Provider;\nexport const useGiven = () => useContext(C);\nexport default "ctx-default";\n`);
    lib("acme-words", `export const word = "word";\nexport const other = "other";\n`);
    for (const [file, text] of Object.entries(written)) put(file, text);
  });
});
test.afterAll(() => dev?.stop());

type Feature = { take: string; draw: string; hook?: string };
const FEATURES: Record<string, Feature> = {
  effect: { take: 'import { useEffect } from "react";', hook: 'useEffect(() => { document.documentElement.dataset.WHO = "ran"; }, []);', draw: "" },
  form: { take: 'import { href, navigate } from "borgo-framework";', draw: '<button onClick={() => navigate("/other")}>{typeof href}</button>' },
  fetch: { take: 'import { apiFetch } from "borgo-framework";', draw: "<i>{typeof apiFetch}</i>" },
  island: { take: 'import { Island } from "borgo-framework";', draw: '<Island name="Tick" />' },
  flush: { take: 'import { flushSync } from "react-dom";', draw: "<i>{typeof flushSync}</i>" },
  root: { take: 'import { createRoot } from "react-dom/client";', draw: "<i>{typeof createRoot}</i>" },
  given: { take: 'import ctx, { useGiven } from "acme-ctx";', hook: "const given = useGiven();", draw: "<i>{ctx} {given}</i>" },
  word: { take: 'import { word } from "acme-words";', draw: "<i>{word}</i>" },
  other: { take: 'import * as words from "acme-words";', draw: "<i>{words.other}</i>" },
  deep: { take: 'import { deep } from "acme-words/b";', draw: "<i>{deep}</i>" },
  own: { take: 'import Badge from "../components/Badge";', draw: '<Badge where="WHO" />' },
};
type Who = "layout" | "page" | "nav" | "beside";
const FILE: Record<Who, string> = { layout: "pages/_layout.tsx", page: "pages/index.tsx", nav: "components/Nav.tsx", beside: "pages/other.tsx" };
const source = (who: Who, features: readonly string[]) => {
  const taken = [...features].sort();
  const part = (of: "take" | "hook" | "draw") => taken.map((name) => FEATURES[name]![of] ?? "").filter(Boolean).join(of === "draw" ? "" : "\n").replaceAll("WHO", who);
  const said = `${who}[${taken.join(",")}]`;
  const body = { layout: '<><Nav /><div id="kids">{children}</div></>', page: "<h1>home</h1>", nav: '<a href="/">home</a>', beside: "<h1>other</h1>" }[who];
  return `import { useState } from "react";
${who === "layout" ? 'import type { ReactNode } from "react";\nimport Nav from "../components/Nav";\n' : ""}${part("take")}
export default function At_${who}(${who === "layout" ? "{ children }: { children: ReactNode }" : ""}) {
  const [is] = useState(${JSON.stringify(said)});
  if (typeof window !== "undefined") ((window as any).__reacts ??= new Set()).add(useState);
  ${part("hook")}
  return <section data-who="${who}">{is}${body}${part("draw")}</section>;
}
`;
};
const START: Record<Who, string[]> = { layout: ["fetch"], page: ["island", "word"], nav: [], beside: ["word", "given"] };
const written = Object.fromEntries((Object.keys(FILE) as Who[]).map((who) => [FILE[who], source(who, START[who])]));

const signature = (at: Record<Who, string[]>, who: Who) => `${who}[${[...at[who]].sort().join(",")}]`;
const drawn = (page: Page) => page.evaluate(() => document.querySelector("#root")?.innerHTML.replace(/<!--.*?-->/g, "").replace(/ data-borgo-[\w-]+="[^"]*"/g, "") ?? "").catch(() => "(loading)");

async function opened(browser: Browser, path = "/") {
  const page = await browser.newPage();
  const said: string[] = [];
  page.on("pageerror", (e) => said.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource|ERR_|EventSource/.test(m.text()) && said.push(m.text()));
  await page.goto(dev.base + path);
  await page.waitForFunction(() => (window as unknown as { __borgoDevConnected?: boolean }).__borgoDevConnected, undefined, { timeout: 30_000 });
  return { page, said };
}

async function save(at: Record<Who, string[]>, ...who: Who[]) {
  for (const one of who) writeFileSync(join(dev.dir, FILE[one]), source(one, at[one]));
}

// the open page, and one loaded now, of the same code
async function same(browser: Browser, open: { page: Page; said: string[] }, at: Record<Who, string[]>, step: string) {
  const wanted = [signature(at, "layout"), signature(at, "nav"), signature(at, "page")];
  for (const one of wanted) await expect.poll(async () => `${open.said[0]?.slice(0, 300) ?? ""}${(await drawn(open.page)) || (await open.page.locator("body").innerText().catch(() => ""))}`, { message: step, timeout: 40_000 }).toContain(one);
  const fresh = await opened(browser);
  try {
    // an island is awake a moment after its page
    const island = wanted.some((one) => one.includes("island"));
    for (const { page } of [open, fresh]) if (island) await expect(page.getByTestId("tick").first()).toBeVisible();
    // but for the island's count: the page that was open may have kept it
    const looks = async (page: Page) => (await drawn(page)).replace(/TICK-0 \d+/g, "TICK-0");
    await expect(async () => expect(await looks(open.page), step).toBe(await looks(fresh.page))).toPass({ timeout: 30_000 });
    for (const [name, { page, said }] of Object.entries({ open, fresh })) {
      const counts = await page.evaluate(() => ({ reacts: (window as any).__reacts?.size, ran: (window as any).__ran ?? {} }));
      expect(counts.reacts, `${step}: Reacts in the ${name} page`).toBe(1);
      expect(Object.values(counts.ran).every((n) => n === 1), `${step}: ${JSON.stringify(counts.ran)} in the ${name} page`).toBe(true);
      expect(said, `${step}: said by the ${name} page`).toEqual([]);
    }
    if (island) {
      const tick = open.page.getByTestId("tick").first();
      const n = Number(/\d+$/.exec((await tick.textContent())!)![0]);
      await tick.click();
      await expect(tick).toHaveText(new RegExp(` ${n + 1}$`));
    }
  } finally {
    await fresh.page.close();
  }
}

const MOVES: [string, Who, (was: string[]) => string[]][] = [
  ["the layout drops its import of borgo", "layout", () => []],
  ["the layout takes react-dom", "layout", (was) => [...was, "flush"]],
  ["the layout takes react-dom/client", "layout", (was) => [...was, "root"]],
  ["the page drops its only island", "page", () => ["word"]],
  ["the page drops a package another page takes", "page", () => ["island"]],
  ["the layout takes that package", "layout", (was) => [...was, "word", "given"]],
  ["what the layout uses takes an island", "nav", () => ["island"]],
  ["another page drops a package this one takes", "beside", () => ["given"]],
];
for (const [name, who, change] of MOVES) {
  test(`${name}, and takes it back`, async ({ browser }) => {
    test.setTimeout(120_000);
    const open = await opened(browser);
    await same(browser, open, START, "before");
    const at = { ...START };
    at[who] = change(at[who]);
    await save(at, who);
    if (who === "beside") await expect.poll(async () => (await fetch(dev.base + "/other").then((r) => r.text()).catch(() => "")).includes(signature(at, who)), { timeout: 40_000 }).toBe(true);
    await open.page.waitForTimeout(who === "beside" ? 1_000 : 0);
    await same(browser, open, at, name);
    await save(START, who);
    if (who === "beside") await expect.poll(async () => (await fetch(dev.base + "/other").then((r) => r.text()).catch(() => "")).includes(signature(START, who)), { timeout: 40_000 }).toBe(true);
    await same(browser, open, START, `${name}, taken back`);
    await open.page.close();
  });
}

// BORGO_MOVES=<seed>:<steps> for a longer walk, or the one that failed
const [seed, steps] = (process.env.BORGO_MOVES ?? "7:16").split(":").map(Number) as [number, number];
test(`${steps} saves at random (seed ${seed}), some of two files and some taken back`, async ({ browser }) => {
  test.setTimeout(60_000 + steps * 20_000);
  let state = seed;
  const random = (n: number) => ((state = (state * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  const open = await opened(browser);
  let at: Record<Who, string[]> = { ...START };
  const past = [at];
  const log: string[] = [];
  for (let step = 0; step < steps; step++) {
    let next = { ...at };
    const touched = new Set<Who>();
    if (past.length > 1 && random(4) === 0) {
      next = past[past.length - 2]!;
      for (const who of Object.keys(FILE) as Who[]) if (next[who] !== at[who]) touched.add(who);
    } else {
      for (let n = 1 + (random(3) === 0 ? 1 : 0); n > 0; n--) {
        const who = (["layout", "page", "nav", "beside"] as const)[random(4)]!;
        const name = Object.keys(FEATURES)[random(Object.keys(FEATURES).length)]!;
        next[who] = next[who].includes(name) ? next[who].filter((one) => one !== name) : [...next[who], name];
        touched.add(who);
      }
    }
    log.push([...touched].map((who) => signature(next, who)).join(" + "));
    await save(next, ...touched);
    past.push(next);
    at = next;
    if (touched.has("beside")) await expect.poll(async () => (await fetch(dev.base + "/other").then((r) => r.text()).catch(() => "")).includes(signature(at, "beside")), { timeout: 40_000 }).toBe(true);
    await same(browser, open, at, `step ${step}: ${log.join(" | ")}`);
  }
  await open.page.close();
  await save(START, ...(Object.keys(FILE) as Who[]));
});
