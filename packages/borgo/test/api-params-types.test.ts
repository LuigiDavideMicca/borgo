// What tsc says when api() is called without what its route needs. Its
// sentence is "Expected 2 arguments, but got 1"; the words of ours are the
// name of the rest parameter, which the line under the error quotes. A name
// changes no call that compiles, and the second test holds that against calls
// of every shape.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const src = resolve(import.meta.dir, "../src/index.ts");

const generated = `
export interface Task { id: number; title: string }
export interface NewTask { title: string }

declare module "borgo-framework" {
  interface ApiRoutes {
    "GET /api/tasks": { response: Task[] };
    "GET /api/tasks/{id}": { response: Task };
    "POST /api/tasks": { response: Task; request: NewTask };
    "PUT /api/tasks/{id}": { response: Task; request: NewTask };
    "GET /api/files/{path...}": { response: string };
    "GET /api/exact/{$}": { response: string };
  }
}

export {};
`;

const tsc = (probe: string, pretty = false) => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-params-types-"));
  try {
    writeFileSync(join(dir, "api-types.ts"), generated);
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
        files: ["api-types.ts", "probe.ts"],
      }),
    );
    const run = Bun.spawnSync(["bunx", "tsc", "-p", dir, "--pretty", String(pretty)], { stdout: "pipe", stderr: "pipe" });
    return { out: (run.stdout.toString() + run.stderr.toString()).replace(/\x1b\[[0-9;]*m/g, ""), code: run.exitCode };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const head = `
import type { ApiClient, ApiOptions } from "borgo-framework";
import { api as browserApi } from "borgo-framework";
import type { Task } from "./api-types";
declare const api: ApiClient;
`;

test("a call without what the route needs is told so, under the error", () => {
  const { out, code } = tsc(
    `${head}
export async function calls() {
  await api("GET /api/tasks/{id}");
  await api("POST /api/tasks");
  await api("PUT /api/tasks/{id}");
  await api("GET /api/files/{path...}");
}
`,
    true,
  );
  expect(code).not.toBe(0);
  expect(out.match(/error TS2554: Expected 2 arguments, but got 1\./g)?.length, out).toBe(4);
  expect(out.match(/Arguments for the rest parameter 'paramsOrBodyTheRouteNeeds' were not provided\./g)?.length, out).toBe(4);
});

test("every call that compiled still does, and every one refused is still refused", () => {
  const { out, code } = tsc(`${head}
export async function calls(id: number, opts: ApiOptions<"GET /api/tasks/{id}">) {
  const all: Task[] = await api("GET /api/tasks");
  await api("GET /api/tasks", {});
  await api("GET /api/tasks", { query: { done: true }, timeout: 500, headers: { "X-A": "1" } });
  await api("GET /api/tasks", undefined);
  await api("GET /api/exact/{$}");
  const one: Task = await api("GET /api/tasks/{id}", { params: { id } });
  await api("GET /api/tasks/{id}", { params: { id: "7" }, query: { full: 1 } });
  await api("GET /api/tasks/{id}", opts);
  await api("GET /api/files/{path...}", { params: { path: "a/b" } });
  await api("POST /api/tasks", { body: { title: "x" } });
  await api("PUT /api/tasks/{id}", { params: { id }, body: { title: "x" } });
  await browserApi("GET /api/tasks/{id}", { params: { id } });
  // a client handed on, and one written by hand in a test
  const handed: ApiClient = api;
  const spread = [{ params: { id } }] as const;
  await handed("GET /api/tasks/{id}", ...spread);
  const fake: ApiClient = (async (_route: string, _options?: unknown) => ({})) as ApiClient;
  void [all, one, fake];

  // @ts-expect-error the param is named id
  await api("GET /api/tasks/{id}", { params: {} });
  // @ts-expect-error the param is named id
  await api("GET /api/tasks/{id}", { params: { key: 1 } });
  // @ts-expect-error params are needed
  await api("GET /api/tasks/{id}", {});
  // @ts-expect-error a body is needed
  await api("POST /api/tasks", {});
  // @ts-expect-error the body is a NewTask
  await api("POST /api/tasks", { body: { name: "x" } });
  // @ts-expect-error no such route
  await api("GET /api/nothing");
  // @ts-expect-error params and a body
  await api("PUT /api/tasks/{id}", { params: { id } });
}
`);
  expect(out.trim(), out).toBe("");
  expect(code).toBe(0);
});

test("useApi() takes the routes that are read, and no other", () => {
  const { out, code } = tsc(`
import { useApi, type ApiReader } from "borgo-framework";
const api: ApiReader = useApi();
export const read = async () => [(await api("GET /api/tasks"))[0]!.title, (await api("GET /api/tasks/{id}", { params: { id: 1 } })).id.toFixed()];
// @ts-expect-error it writes
void api("POST /api/tasks", { body: { title: "x" } });
// @ts-expect-error no such route
void api("GET /api/none");
// @ts-expect-error what its path needs
void api("GET /api/tasks/{id}");
`);
  expect([out, code]).toEqual(["", 0]);
});
