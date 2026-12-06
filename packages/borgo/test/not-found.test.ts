import { describe, expect, test } from "bun:test";
import { notFound } from "../src/index";
import { NOT_FOUND_HEADER } from "../src/router";
import { answerNotFound } from "../src/util";

const sendJson = (_: Request, value: unknown, init?: ResponseInit) => Response.json(value, init);
const page404 = (cookies: string[]) => {
  const headers = new Headers({ "Content-Type": "text/html; charset=utf-8" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return Promise.resolve(new Response("<h1>404</h1>", { status: 404, headers }));
};
const ask = (path: string, init?: RequestInit) => {
  const req = new Request(`http://app.test${path}`, init);
  return [req, new URL(req.url)] as const;
};

describe("notFound()", () => {
  test("is an empty 404 that carries the mark the server reads", () => {
    const said = notFound();
    expect(said.status).toBe(404);
    expect(said.headers.get(NOT_FOUND_HEADER)).toBe("1");
    expect(said.body).toBeNull();
  });
});

describe("answerNotFound", () => {
  test("a document is answered with the app's 404 page", async () => {
    const [req, url] = ask("/docs/nothing");
    const res = await answerNotFound(req, url, notFound(), { page: page404, sendJson });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("<h1>404</h1>");
    expect(res.headers.has(NOT_FOUND_HEADER)).toBe(false);
  });

  test("without a 404 page the answer is plain, and unmarked", async () => {
    const [req, url] = ask("/docs/nothing");
    const res = await answerNotFound(req, url, notFound(), { page: null, sendJson });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("not found");
    expect(res.headers.has(NOT_FOUND_HEADER)).toBe(false);
  });

  test("the props of a client navigation are told so, and no page is rendered for them", async () => {
    const [req, url] = ask("/docs/nothing?__borgo=props");
    let rendered = 0;
    const res = await answerNotFound(req, url, notFound(), { page: (c) => (rendered++, page404(c)), sendJson });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ notFound: true });
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.has(NOT_FOUND_HEADER)).toBe(false);
    expect(rendered).toBe(0);
  });

  test("a form the runtime posted is answered plainly: it reloads into the page", async () => {
    const [req, url] = ask("/docs/nothing", { method: "POST", headers: { "x-borgo-action": "1" } });
    let rendered = 0;
    const res = await answerNotFound(req, url, notFound(), { page: (c) => (rendered++, page404(c)), sendJson });
    expect(res.status).toBe(404);
    expect(res.headers.get("X-Borgo")).toBeNull();
    expect(res.headers.has(NOT_FOUND_HEADER)).toBe(false);
    expect(rendered).toBe(0);
  });

  test("a form the browser posted by itself gets the page", async () => {
    const [req, url] = ask("/docs/nothing", { method: "POST" });
    const res = await answerNotFound(req, url, notFound(), { page: page404, sendJson });
    expect(await res.text()).toBe("<h1>404</h1>");
  });

  test("cookies set on the way are kept, at every door", async () => {
    const said = () => {
      const res = notFound();
      res.headers.append("Set-Cookie", "session=; Max-Age=0");
      res.headers.append("Set-Cookie", "seen=1");
      return res;
    };
    for (const [path, init, page] of [
      ["/x", undefined, page404],
      ["/x", undefined, null],
      ["/x?__borgo=props", undefined, page404],
      ["/x", { method: "POST", headers: { "x-borgo-action": "1" } }, page404],
    ] as const) {
      const [req, url] = ask(path, init as RequestInit | undefined);
      const res = await answerNotFound(req, url, said(), { page, sendJson });
      expect(res.headers.getSetCookie(), path).toEqual(["session=; Max-Age=0", "seen=1"]);
    }
  });

  test("a 404 page whose own loader says notFound() ends in the plain answer, not in a loop", async () => {
    const [req, url] = ask("/docs/nothing");
    let rendered = 0;
    const res = await answerNotFound(req, url, notFound(), { page: async () => (rendered++, notFound()), sendJson });
    expect(rendered).toBe(1);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("not found");
    expect(res.headers.has(NOT_FOUND_HEADER)).toBe(false);
  });
});
