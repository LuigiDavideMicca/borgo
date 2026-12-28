// what useMutation takes and gives, held by tsc against a route map written
// here: every expectation as code, every refusal as an expect-error directive
// that fails when unused
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const src = resolve(import.meta.dir, "../src").replaceAll("\\", "/");

const probe = `
import { ApiError } from "borgo-framework";
import { useMutation, useShown } from "borgo-framework/mutation";

interface Task { id: number; title: string }
declare module "borgo-framework" {
  interface ApiRoutes {
    "GET /api/tasks": { response: Task[] };
    "POST /api/tasks": { response: Task; request: { title: string }; errors: { 422: { error: string; fields: Record<string, string> } } };
    "DELETE /api/tasks/{id}": { response: { deleted: boolean } };
    "POST /api/clear": { response: { cleared: number } };
  }
}
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const same = <A, B>(_: Same<A, B> extends true ? true : never) => {};

export async function Page(props: { tasks: Task[]; count: number }) {
  const tasks = useShown(props.tasks);
  const count = useShown(props.count);
  same<typeof tasks.value, Task[]>(true);
  const add = useMutation("POST /api/tasks", { on: tasks, optimistic: (now, { body }) => [...now, { id: 0, title: body.title.trim() }] });
  const remove = useMutation("DELETE /api/tasks/{id}", { on: tasks, optimistic: (now, { params }) => now.filter((t) => t.id !== params.id) });
  const clear = useMutation("POST /api/clear", { on: count, optimistic: () => 0, repeat: true });

  const said = await add.run({ body: { title: "x" }, signal: new AbortController().signal });
  if (said.ok) same<typeof said.data, Task>(true);
  else if (ApiError.is(said.error, "POST /api/tasks", 422)) {
    const body = said.error.json();
    same<typeof body, { error: string; fields: Record<string, string> } | undefined>(true);
  }
  same<typeof add.data, Task | undefined>(true);
  add.fields.title?.toUpperCase();
  await remove.run({ params: { id: 7 } });
  await clear.run();

  // @ts-expect-error the route needs its body
  void add.run();
  // @ts-expect-error a body of another shape
  void add.run({ body: { name: "x" } });
  // @ts-expect-error the route needs its param
  void remove.run({});
  // @ts-expect-error a read is no mutation
  useMutation("GET /api/tasks");
  // @ts-expect-error not a route
  useMutation("POST /api/nope");
  // @ts-expect-error the change gives back the data's own type
  useMutation("POST /api/clear", { on: tasks, optimistic: () => 0 });
  // @ts-expect-error a change of nothing said
  useMutation("POST /api/clear", { optimistic: () => 0 });
}
`;

test("useMutation and useShown are typed from the route and the data", () => {
  // in the package's own folder, where react's types resolve
  const dir = mkdtempSync(join(import.meta.dir, ".mutation-types-"));
  try {
    writeFileSync(join(dir, "probe.ts"), probe);
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true, noEmit: true, target: "es2022", lib: ["es2023", "dom", "dom.iterable"], module: "esnext", moduleResolution: "bundler", skipLibCheck: true,
          paths: { "borgo-framework": [`${src}/index.ts`], "borgo-framework/mutation": [`${src}/mutation.ts`] },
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
