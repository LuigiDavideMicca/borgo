// For the tests of an app: what a loader or an action is handed, built by
// hand. A loader is a function of its context, and a test that calls one
// should not have to know every field the context has - or learn of a new
// one by failing to compile.
//
//   import { loaderContext } from "borgo-framework/testing";
//
//   test("the page shows the tasks of whoever is signed in", async () => {
//     const props = await loader(
//       loaderContext({
//         url: "/tasks?done=1",
//         session: { userId: 7 },
//         api: { "GET /api/tasks": () => ({ tasks: [{ id: 1, title: "x" }] }) },
//       }),
//     );
//     expect(props.tasks).toHaveLength(1);
//   });
//
// Nothing here runs in an app: it is imported by tests alone.
import type { ApiClient } from "./api";
import { ApiError } from "./api";
import type { ActionContext, LoaderContext, RouteParamValues } from "./router";
import { permissionsOf } from "./given-permissions";
import type { PermissionScope } from "./permission-scope";
import { onceFor } from "./util";
import { createTranslator, type Messages } from "./messages";
// the parity borgo i18n check runs, for an app's own test of its files
export { messageParity } from "./messages";

// what an api route answers in a test: a value, or a function of what the
// loader sent - its path params, its query, its body
type Answer = unknown | ((sent: { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown }) => unknown);

export type ContextInit = {
  // a path, or a whole address; "/" when the loader does not look
  url?: string;
  method?: string;
  // a body for an action: FormData, a string, or anything Request takes
  body?: BodyInit;
  headers?: Record<string, string>;
  params?: RouteParamValues;
  // the page's language, and the messages its t() reads
  lang?: string;
  messages?: Messages;
  // who is signed in; nobody when absent
  session?: Record<string, unknown> | null;
  locals?: Record<string, unknown>;
  // what the guards above the page handed down (2.0); {} when absent
  guarded?: Record<string, unknown>;
  // the visitor's country, "IT"; "" when absent
  country?: string;
  // the answers of the api routes the loader calls, by route. A route that
  // is called and not listed fails the test with its name: a loader that
  // starts calling another route should say so. An Error as an answer, or
  // thrown by the function, is what the call throws - an ApiError to stand
  // for a refusal.
  api?: Record<string, Answer>;
  // what the visitor may do, by action: true, false, or the ids it is true
  // of. An action that is asked and not listed fails the test with its name.
  can?: Record<string, boolean | readonly (string | number)[]>;
};

// the calls a context's api received, in order, for a test that checks them
export type Calls = Array<{ route: string; params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown }>;

export function loaderContext<P extends string | RouteParamValues = Record<string, string>>(
  init: ContextInit = {},
): LoaderContext<P> & { calls: Calls } {
  const calls: Calls = [];
  const answers = init.api ?? {};
  const api = (async (route: string, opts?: { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown }) => {
    calls.push({ route, ...opts });
    if (!(route in answers)) {
      throw new Error(`borgo-framework/testing: the loader called ${route}, which this test gave no answer for`);
    }
    const answer = answers[route];
    const value = typeof answer === "function" ? await (answer as (sent: unknown) => unknown)(opts ?? {}) : answer;
    if (value instanceof Error) throw value;
    return value;
  }) as unknown as ApiClient;
  const url = new URL(init.url ?? "/", "http://localhost");
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  return {
    request: new Request(url, { method, body: init.body, headers: init.headers }),
    params: (init.params ?? {}) as LoaderContext<P>["params"],
    api,
    apiUrl: "http://localhost",
    session: (init.session ?? null) as LoaderContext["session"],
    locals: (init.locals ?? {}) as LoaderContext["locals"],
    guarded: (init.guarded ?? {}) as LoaderContext["guarded"],
    once: onceFor(),
    ...(init.lang ? { lang: init.lang } : {}),
    t: createTranslator(init.lang ?? "en", init.messages ?? {}),
    country: init.country ?? "",
    ...permissionsOf((asked) => ({ ask: async (action: string, resources: unknown[]) => {
      const may = init.can && Object.hasOwn(init.can, action) ? init.can[action]! : undefined;
      if (may === undefined) throw new Error(`borgo-framework/testing: ${asked} was asked, and this test does not say what the visitor may: can: { ${JSON.stringify(action)}: true }`);
      return { allowed: resources.map((id) => (typeof may === "boolean" ? may : may.map(String).includes(String(id)))), session: !!init.session };
    } }) as unknown as PermissionScope),
    calls,
  };
}

// The same for an action: a form, posted.
//
//   const data = await action(actionContext({ form: { title: "x" }, session: { userId: 7 }, api: { "POST /api/tasks": {} } }));
export function actionContext<P extends string | RouteParamValues = Record<string, string>>(
  init: ContextInit & { form?: Record<string, string | string[]> } = {},
): ActionContext<P> & { calls: Calls } {
  let body = init.body;
  if (init.form) {
    const form = new FormData();
    for (const [name, value] of Object.entries(init.form)) {
      for (const one of Array.isArray(value) ? value : [value]) form.append(name, one);
    }
    body = form;
  }
  return loaderContext({ ...init, body, method: init.method ?? "POST" }) as unknown as ActionContext<P> & { calls: Calls };
}

// a refusal of the api, for an answer: refused(404, { error: "no such task" })
export const refused = (status: number, body: unknown = {}, route = "test") => new ApiError(status, JSON.stringify(body), route);
