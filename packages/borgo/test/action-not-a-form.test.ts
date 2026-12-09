import { afterAll, beforeAll, expect, test } from "bun:test";
import { matchRoute, type PageModule, type Route } from "../src/router";
import { runAction, type ActionOptions } from "../src/util";

// A page's action reads request.formData(), and a json post - or a multipart
// one without its boundary - makes bun throw. That reached serve() as an
// action's error: a _500 render and a stack trace in the log for every such
// post, which anyone could send (found by the 1.4 stability soak). It is the
// client's mistake, and answered 400 without a word in the log. Real http
// against a real bun server, as action-413.test.ts does.

const errors: unknown[] = [];

const route: Route = {
  pattern: "/form",
  file: "form.tsx",
  module: {
    default: () => null,
    action: async ({ request }: { request: Request }) => {
      const form = await request.formData();
      return { title: String(form.get("title") ?? "") };
    },
  } as unknown as PageModule,
  layouts: [],
};
const broken: Route = {
  ...route,
  pattern: "/broken",
  module: {
    default: () => null,
    action: async () => {
      throw new TypeError("a bug of the action's own");
    },
  } as unknown as PageModule,
};

const options = (): ActionOptions => ({
  dev: false,
  apiUrl: "http://api.test/api",
  serverError: null,
  csrfRejects: async () => false,
  maxBody: 1 << 20,
  apiFor: () => ({}) as never,
  runLoader: async () => ({ loaded: true }),
  renderPage: async (_req, _route, _params, status, extra) =>
    new Response(JSON.stringify(extra ?? {}), { status, headers: { "Content-Type": "text/html" } }),
  sendJson: (_req, value, init) => Response.json(value, init),
  renderOverlay: () => "overlay",
  onError: (e) => errors.push(e),
});

let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    development: false,
    async fetch(req) {
      const url = new URL(req.url);
      try {
        const answered = await runAction(req, matchRoute(url.pathname, [route, broken]), options());
        return answered ?? new Response("no action", { status: 405 });
      } catch (error) {
        // what serve() does with an action's error: its 500
        errors.push(error);
        return new Response("internal server error", { status: 500 });
      }
    },
  });
});
afterAll(() => server?.stop(true));

const post = (path: string, type: string, body: string, enhanced = false) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: { "Content-Type": type, ...(enhanced ? { "X-Borgo-Action": "1" } : {}) },
    body,
  });

test("a json body posted to a page's action is a 400, not the action's 500", async () => {
  errors.length = 0;
  for (const enhanced of [false, true]) {
    const res = await post("/form", "application/json", '{"title":"x"}', enhanced);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("not a form");
    expect(res.headers.get("cache-control")).toContain("no-store");
  }
  const multipart = await post("/form", "multipart/form-data", "--x\r\n");
  expect(multipart.status).toBe(400);
  expect(errors).toEqual([]);
});

test("a form still reaches the action, and the action's own error is still its 500", async () => {
  const res = await post("/form", "application/x-www-form-urlencoded", "title=hello");
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("hello");
  errors.length = 0;
  const failing = await post("/broken", "application/x-www-form-urlencoded", "title=hello");
  expect(failing.status).toBe(500);
  expect(errors.length).toBe(1);
});
