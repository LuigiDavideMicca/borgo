import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ApiError, api } from "../src/index";

// the browser's typed client reads location and document at call time, and
// sends through fetch: stubs of the three are the whole browser it needs
type Sent = { url: string; method: string; headers: Record<string, string>; body: string | null; redirect: string };
let sent: Sent[] = [];
let answer: () => Response | Promise<Response> = () => Response.json({ ok: true });
const g = globalThis as { location?: unknown; document?: unknown; fetch: typeof fetch };
const before = { location: g.location, document: g.document, fetch: g.fetch };
const untyped = api as unknown as (route: string, options?: Record<string, unknown>) => Promise<any>;

beforeEach(() => {
  sent = [];
  answer = () => Response.json({ ok: true });
  g.location = { ...((before.location as object) ?? {}), origin: "https://app.test", href: "https://app.test/w/acme", protocol: "https:", host: "app.test" };
  g.document = { cookie: "theme=dark; borgo_csrf=tok-123; other=1" };
  g.fetch = (async (input: Request) => {
    sent.push({
      url: input.url,
      method: input.method,
      headers: Object.fromEntries(input.headers),
      body: input.body ? await input.text() : null,
      redirect: input.redirect,
    });
    return answer();
  }) as unknown as typeof fetch;
});

afterEach(() => {
  g.location = before.location;
  g.document = before.document;
  g.fetch = before.fetch;
});

describe("api, in the browser", () => {
  test("a read goes to the page's own origin, typed path filled, with no token", async () => {
    answer = () => Response.json({ tasks: [1, 2] });
    const out = await untyped("GET /api/w/{workspace}/tasks", { params: { workspace: "acme co" }, query: { done: false } });
    expect(out).toEqual({ tasks: [1, 2] });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://app.test/api/w/acme%20co/tasks?done=false");
    expect(sent[0].method).toBe("GET");
    expect(sent[0].headers["x-csrf-token"]).toBeUndefined();
  });

  test.each(["POST", "PUT", "PATCH", "DELETE"])("%s carries the csrf token of the page's cookie, and its body as json", async (method) => {
    await untyped(`${method} /api/tasks/{id}`, { params: { id: 7 }, body: { title: "a" } });
    expect(sent[0].url).toBe("https://app.test/api/tasks/7");
    expect(sent[0].method).toBe(method);
    expect(sent[0].headers["x-csrf-token"]).toBe("tok-123");
    expect(sent[0].headers["content-type"]).toBe("application/json");
    expect(sent[0].body).toBe('{"title":"a"}');
  });

  // no cookie yet: the page that made the call rendered no form, so the
  // server issued none. The browser issues itself the token and echoes it
  test("with no csrf cookie yet the browser issues one and the call echoes it", async () => {
    g.document = { cookie: "" };
    await untyped("POST /api/tasks", { body: {} });
    const echoed = sent[0].headers["x-csrf-token"];
    expect(echoed).toMatch(/^[0-9a-f]{32}$/);
    expect((g.document as { cookie: string }).cookie).toStartWith(`__Host-borgo_csrf=${echoed}; Path=/; SameSite=Lax`);
  });

  // the failure direction: a browser that keeps no cookies. The request still
  // goes, with no header, and the proxy's 403 comes back as the error it is
  test("where no cookie can be kept the call is sent bare and the refusal is an ApiError", async () => {
    g.document = {
      get cookie() {
        return "";
      },
      set cookie(_: string) {},
    };
    answer = () => new Response('{"error":"csrf"}', { status: 403 });
    const failed = await untyped("POST /api/tasks", { body: {} }).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ApiError);
    expect((failed as ApiError).status).toBe(403);
    expect((failed as ApiError).body).toBe('{"error":"csrf"}');
    expect(sent[0].headers["x-csrf-token"]).toBeUndefined();
  });

  test("a refusal throws ApiError with the status and the body the api wrote", async () => {
    answer = () => new Response('{"error":"that username is taken","field":"username"}', { status: 409 });
    const failed = await untyped("POST /api/signup", { body: {} }).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ApiError);
    expect((failed as ApiError).status).toBe(409);
    expect(JSON.parse((failed as ApiError).body).field).toBe("username");
  });

  test("a redirect is not followed: it is the api's answer", async () => {
    await untyped("GET /api/x");
    expect(sent[0].redirect).toBe("manual");
  });

  test("a network failure is not retried: it is the visitor's connection, said once", async () => {
    let calls = 0;
    g.fetch = (async () => {
      calls++;
      throw Object.assign(new Error("unable to connect"), { code: "ConnectionRefused" });
    }) as unknown as typeof fetch;
    await expect(untyped("GET /api/x")).rejects.toThrow("unable to connect");
    expect(calls).toBe(1);
  });

  test("a param that would change the path is refused before anything is sent", async () => {
    await expect(untyped("DELETE /api/tasks/{id}", { params: { id: ".." } })).rejects.toThrow("dot segment");
    await expect(untyped("DELETE /api/tasks/{id}", { params: {} })).rejects.toThrow("missing param");
    expect(sent).toEqual([]);
  });

  test("on the server it says which api to use instead", () => {
    g.location = undefined;
    expect(() => untyped("GET /api/x")).toThrow("its context carries");
  });
});
