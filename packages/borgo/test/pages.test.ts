import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pageItems, pages, type Page } from "../src/api";

const list = (size: number, per: number) => {
  const asked: (string | undefined)[] = [];
  const fetchPage = async (cursor: string | undefined): Promise<Page<number>> => {
    asked.push(cursor);
    const from = cursor ? Number(cursor.slice(1)) : 0;
    const items = Array.from({ length: Math.min(per, size - from) }, (_, i) => from + i);
    return from + per < size ? { items, next: `c${from + per}` } : { items };
  };
  return { asked, fetchPage };
};

test("pages walks to the page without a next, handing each cursor back as it came", async () => {
  const { asked, fetchPage } = list(7, 3);
  const seen: number[][] = [];
  for await (const page of pages(fetchPage)) seen.push(page.items);
  expect(seen).toEqual([[0, 1, 2], [3, 4, 5], [6]]);
  expect(asked).toEqual([undefined, "c3", "c6"]);
});

test("pageItems is every item in order, and a break asks for no more pages", async () => {
  const all: number[] = [];
  for await (const n of pageItems(list(5, 2).fetchPage)) all.push(n);
  expect(all).toEqual([0, 1, 2, 3, 4]);

  const { asked, fetchPage } = list(100, 10);
  for await (const n of pageItems(fetchPage)) if (n === 12) break;
  expect(asked).toEqual([undefined, "c10"]);
});

test("an empty list is one page, and an empty or null next ends it", async () => {
  let calls = 0;
  for await (const page of pages(async () => ({ items: [] as string[], next: calls++ === 0 ? "" : "x" }))) expect(page.items).toEqual([]);
  expect(calls).toBe(1);
  calls = 0;
  for await (const _ of pages(async () => ({ items: [1], next: (calls++, null) }))) void _;
  expect(calls).toBe(1);
});

test("a list that never ends is stopped: a cursor answered twice, and more pages than most", async () => {
  const stuck = async () => ({ items: [1], next: "same" });
  const walk = async (fetchPage: (c: string | undefined) => Promise<Page<number>>, most?: number) => {
    let n = 0;
    for await (const _ of pages(fetchPage, most ? { most } : {})) n++;
    return n;
  };
  expect(walk(stuck)).rejects.toThrow("already answered");
  let i = 0;
  expect(walk(async () => ({ items: [1], next: `c${i++}` }), 5)).rejects.toThrow("longer than 5 pages");
});

const src = resolve(import.meta.dir, "../src/index.ts");
const probe = `
import { pageItems, pages, type ApiClient, type Page } from "borgo-framework";

interface Task { id: number; title: string }

declare module "borgo-framework" {
  interface ApiRoutes {
    // as borgogen writes a borgo.Page[Task]
    "GET /api/tasks": { response: { items: Array<Task>; next?: string } };
    "GET /api/plain": { response: { ok: boolean } };
  }
}

declare const api: ApiClient;

export async function walk() {
  for await (const page of pages((cursor) => api("GET /api/tasks", { query: { limit: 50, ...(cursor && { cursor }) } }))) {
    const first: Task | undefined = page.items[0];
    const next: string | undefined = page.next;
    void first, next;
  }
  for await (const task of pageItems((cursor) => api("GET /api/tasks", { query: cursor ? { cursor } : {} }))) {
    task.title.toUpperCase();
    // @ts-expect-error a task has no such member
    task.nope;
  }
  const page: Page<Task> = await api("GET /api/tasks");
  // @ts-expect-error a response that is no page has no items to walk
  for await (const item of pageItems(() => api("GET /api/plain"))) void item;
  return page;
}
`;

test("the generated type of a borgo.Page is what pages and pageItems walk", () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-pages-"));
  try {
    writeFileSync(join(dir, "probe.ts"), probe);
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: "es2022",
          lib: ["es2022", "dom"],
          module: "esnext",
          moduleResolution: "bundler",
          skipLibCheck: true,
          paths: { "borgo-framework": [src.replaceAll("\\", "/")] },
        },
        files: ["probe.ts"],
      }),
    );
    const run = Bun.spawnSync(["bunx", "tsc", "-p", dir], { stdout: "pipe", stderr: "pipe" });
    const out = run.stdout.toString() + run.stderr.toString();
    expect(out.trim(), out).toBe("");
    expect(run.exitCode).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
