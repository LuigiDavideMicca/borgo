import { describe, expect, spyOn, test } from "bun:test";
import { ApiError } from "../src/api";
import type { ActionContext, LoaderContext } from "../src/router";
import { actionContext, loaderContext, refused } from "../src/testing";

// a loader and an action, as an app writes them
async function loader({ api, params, request, session, once }: LoaderContext) {
  if (!session) return { tasks: [], who: null };
  const done = new URL(request.url).searchParams.get("done") === "1";
  const list = (await once("tasks", () => (api as any)("GET /api/lists/{list}/tasks", { params: { list: params.list }, query: { done } }))) as { tasks: unknown[] };
  await once("tasks", () => {
    throw new Error("asked twice");
  });
  return { tasks: list.tasks, who: (session as any).userId };
}

async function action({ api, request }: ActionContext) {
  const form = await request.formData();
  try {
    await (api as any)("POST /api/tasks", { body: { title: String(form.get("title")), tags: form.getAll("tag") } });
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return { error: (error.json() as any).error };
    throw error;
  }
}

describe("borgo-framework/testing", () => {
  test("a loader is called with what it reads and nothing a test must invent", async () => {
    const context = loaderContext({
      url: "/lists/home?done=1",
      params: { list: "home" },
      session: { userId: 7 },
      api: { "GET /api/lists/{list}/tasks": ({ params, query }: any) => ({ tasks: [params.list, query.done] }) },
    });
    expect(await loader(context)).toEqual({ tasks: ["home", true], who: 7 });
    expect(context.calls).toEqual([{ route: "GET /api/lists/{list}/tasks", params: { list: "home" }, query: { done: true } }]);
  });

  test("nobody signed in, and no route answered, is the default", async () => {
    expect(await loader(loaderContext())).toEqual({ tasks: [], who: null });
  });

  test("a route the test gave no answer for fails by its name", async () => {
    await expect(loader(loaderContext({ session: { userId: 1 }, params: { list: "x" } }))).rejects.toThrow("GET /api/lists/{list}/tasks");
  });

  test("an action is posted a form, and a refusal is an ApiError as in production", async () => {
    const posted = actionContext({ form: { title: "write the docs", tag: ["a", "b"] }, api: { "POST /api/tasks": {} } });
    expect(await action(posted)).toEqual({ ok: true });
    expect(posted.request.method).toBe("POST");
    expect(posted.calls[0].body).toEqual({ title: "write the docs", tags: ["a", "b"] });
    const taken = actionContext({ form: { title: "x" }, api: { "POST /api/tasks": refused(409, { error: "there is one by that name" }) } });
    expect(await action(taken)).toEqual({ error: "there is one by that name" });
    const broken = actionContext({ form: { title: "x" }, api: { "POST /api/tasks": () => refused(500) } });
    await expect(action(broken)).rejects.toBeInstanceOf(ApiError);
  });
});

test("what the visitor may is the test's to say", async () => {
  const { can, canEach, denied } = loaderContext({ can: { "tasks.list": true, "tasks.delete": [7, "8"] }, session: { id: 1 } }) as any;
  expect([await can("tasks.list"), await can("tasks.delete", "7"), await can("tasks.delete", 9), await canEach("tasks.delete", [8, 9])]).toEqual([true, true, false, [true, false]]);
  expect([await denied("tasks.list"), (await denied("tasks.delete", 9)).status, (await (actionContext({ can: { "tasks.list": false } }) as any).denied("tasks.list")).status]).toEqual([null, 403, 401]);
  await expect(can("tasks.edit", 1)).rejects.toThrow('can("tasks.edit") was asked, and this test does not say what the visitor may: can: { "tasks.edit": true }');
});

test("a loader that returns can itself is told that it does not reach the browser", async () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    // (a module of its own: the line is said once for each process)
    const { nobodysPermissions } = (await import(`../src/given-permissions${"?told"}`)) as typeof import("../src/given-permissions");
    const { can, denied } = nobodysPermissions();
    expect([JSON.stringify({ a: 1, can }), JSON.stringify({ denied })]).toEqual(['{"a":1}', "{}"]);
    expect(warned.mock.calls.map(String)).toEqual([expect.stringContaining("Return its answer")]);
  } finally {
    warned.mockRestore();
  }
});
