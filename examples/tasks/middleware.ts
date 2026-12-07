import { next, redirect, rewrite, type PageMiddleware } from "borgo-framework";

// the guard of the pages only a signed-in user sees, in one place instead of
// inside each loader. It runs before the loader, the props a client
// navigation fetches, and the page's action - all three - with the session go
// already verified, so no page here asks the api who is signed in just to
// decide whether to render
export const matcher = ["/account", "/attach", "/walk", "/ramble", "/where"];

export const middleware: PageMiddleware = (request, { session, country }) => {
  // the country the front decided, as the page's loader reads it:
  // e2e/country.e2e.ts compares the two
  if (new URL(request.url).pathname === "/where") return next({ headers: { "x-country": country || "unknown" } });
  // an address that answers with another page's document: the url stays
  // /walk, which has a page of its own, and the page is /steps.
  // e2e/nav.e2e.ts holds what the browser makes of it
  if (new URL(request.url).pathname === "/walk") return rewrite("/steps");
  // the same, at an address that has no page at all
  if (new URL(request.url).pathname === "/ramble") return rewrite("/steps");
  if (!session) return redirect("/login");
  // next() can add response headers; e2e/middleware.e2e.ts reads this one to
  // tell a page the guard let through from one it never saw
  return next({ headers: { "x-account-guard": "middleware.ts" } });
};
