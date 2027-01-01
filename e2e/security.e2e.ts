import { expect, test, type Page } from "@playwright/test";

// What docs/security.md promises, where only a browser can say whether it
// holds: that text from an address never runs, that the policy the document
// carries is one the browser enforces, that a copy of a cached page works in
// two visitors' browsers under two nonces. The rest of the matrix
// (docs/design/security-tests.md) is held by the Go and bun tests named
// there; this file is its last column. Against the example app, read-only:
// nothing here writes a task or drops a cached page.

declare global {
  interface Window {
    pwned?: number;
    __violations?: string[];
  }
}

// every refusal of the policy, as the page itself saw it, from before its first script
const watchPolicy = (page: Page) =>
  page.addInitScript(() => {
    window.__violations = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__violations!.push(`${e.effectiveDirective} ${e.blockedURI || "inline"}`));
  });

// a dialog is a script that ran: none is expected anywhere in this file
const noDialogs = (page: Page) => {
  const seen: string[] = [];
  page.on("dialog", (dialog) => {
    seen.push(dialog.message());
    void dialog.dismiss();
  });
  return seen;
};

const HOSTILE = [
  `"><script>window.pwned=1</script>`,
  `'><img src=x onerror=window.pwned=1>`,
  `</title><script>window.pwned=1</script>`,
  `</script><script>window.pwned=1</script>`,
  `<svg onload=window.pwned=1>`,
  `javascript:window.pwned=1`,
  `--><script>window.pwned=1</script><!--`,
];

test("text in an address never runs: in the path, the query and the fragment, on a page and on the 404 page", async ({ page }) => {
  test.setTimeout(240_000);
  await watchPolicy(page);
  const dialogs = noDialogs(page);
  for (const said of HOSTILE) {
    const encoded = encodeURIComponent(said);
    for (const target of [`/${encoded}`, `/about?q=${encoded}&next=${encoded}`, `/?${encoded}`, `/about#${encoded}`, `/en/blog/${encoded}`, `/no-such-page/${encoded}?x=${encoded}`]) {
      const res = await page.goto(target, { waitUntil: "load" });
      // whatever the status, the document is one borgo wrote, under its policy
      expect([target, res!.status() < 500]).toEqual([target, true]);
      expect([target, await page.evaluate(() => window.pwned)]).toEqual([target, undefined]);
      // nothing of the address became an element that loads or runs
      expect([target, await page.locator("img[onerror], svg[onload], [onmouseover], base").count()]).toEqual([target, 0]);
      // and the policy refused nothing: there was no injected script for it to refuse
      expect([target, (await page.evaluate(() => window.__violations)) ?? []]).toEqual([target, []]);
    }
  }
  expect(dialogs).toEqual([]);
});

test("the policy the document carries is one the browser enforces: no inline script, no eval, no script of another origin", async ({ page }) => {
  await watchPolicy(page);
  const res = await page.goto("/about");
  const csp = res!.headers()["content-security-policy"]!;
  const scripts = /script-src[^;]*/.exec(csp)![0];
  expect(scripts).toMatch(/'nonce-[^']+'/);
  expect(scripts).not.toContain("unsafe-inline");
  expect(scripts).not.toContain("unsafe-eval");
  // an inline script written into the page after the fact, as an injection would be
  const ran = await page.evaluate(async () => {
    const inline = document.createElement("script");
    inline.textContent = "window.pwned = 1";
    document.body.append(inline);
    const handler = document.createElement("div");
    handler.setAttribute("onclick", "window.pwned = 2");
    document.body.append(handler);
    handler.click();
    // from a task of the page's own: what the test's driver evaluates is let
    // past the policy by the browser, and would say eval works
    let evaluated = false;
    setTimeout(() => {
      try {
        // eslint-disable-next-line no-eval
        (0, eval)("window.pwned = 3");
        evaluated = true;
      } catch {}
    }, 0);
    const foreign = document.createElement("script");
    foreign.src = "https://evil.example/x.js";
    document.body.append(foreign);
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { pwned: window.pwned, evaluated, violations: window.__violations ?? [] };
  });
  expect(ran.pwned).toBeUndefined();
  expect(ran.evaluated).toBe(false);
  expect(ran.violations.some((v) => v.startsWith("script-src"))).toBe(true);
  expect(ran.violations.length).toBeGreaterThanOrEqual(3);
  // and it may not be framed, nor post a form elsewhere, nor set a <base>
  for (const directive of ["frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'self'"]) expect(csp).toContain(directive);
});

test("a cached page is given to each visitor under a nonce of its own, and runs under it", async ({ page, request }) => {
  await watchPolicy(page);
  // settle the copy, then read it twice
  await request.get("/news");
  const nonceOf = (csp: string | undefined) => /'nonce-([^']+)'/.exec(csp ?? "")?.[1];
  const first = await request.get("/news");
  const second = await request.get("/news");
  const a = nonceOf(first.headers()["content-security-policy"]);
  const b = nonceOf(second.headers()["content-security-policy"]);
  expect(a).toBeTruthy();
  expect(b).toBeTruthy();
  expect(a).not.toBe(b);
  // every script of each document carries that answer's nonce, and no other answer's
  const [bodyA, bodyB] = [await first.text(), await second.text()];
  for (const [body, own, other] of [
    [bodyA, a!, b!],
    [bodyB, b!, a!],
  ] as const) {
    const tags = body.match(/<script\b[^>]*>/g) ?? [];
    expect(tags.length).toBeGreaterThan(0);
    for (const tag of tags) {
      if (/type="application\/(ld\+)?json"/.test(tag)) continue;
      expect(tag).toContain(`nonce="${own}"`);
    }
    expect(body).not.toContain(other);
  }
  // in a browser: the page's own scripts run, and the policy refuses none of them
  const res = await page.goto("/news");
  expect(res!.status()).toBe(200);
  await page.waitForLoadState("networkidle");
  expect((await page.evaluate(() => window.__violations)) ?? []).toEqual([]);
});

test("every kind of answer leaves with the security headers", async ({ request }) => {
  for (const target of ["/", "/about", "/news", "/no-such-page", "/api/no-such-route", "/healthz", "/assets/no-such-file.js", "/favicon.ico", "/sitemap.xml", "/robots.txt"]) {
    const res = await request.get(target, { maxRedirects: 0 });
    const headers = res.headers();
    expect([target, headers["x-content-type-options"]]).toEqual([target, "nosniff"]);
    expect([target, headers["x-frame-options"]]).toEqual([target, "DENY"]);
    expect([target, headers["referrer-policy"]]).toEqual([target, "strict-origin-when-cross-origin"]);
    expect([target, headers["x-powered-by"]]).toEqual([target, undefined]);
    if ((headers["content-type"] ?? "").includes("text/html")) {
      expect([target, /script-src[^;]*'unsafe-(inline|eval)'/.test(headers["content-security-policy"] ?? "missing 'unsafe-inline'")]).toEqual([target, false]);
    }
  }
});

test("what is not public is not an address: the app's source, its dotfiles, the build's own files, a source map", async ({ request }) => {
  for (const target of [
    "/.env", "/.env.local", "/.git/config", "/.git/HEAD", "/.borgo/content.json", "/.borgo/site.json", "/.borgo/middleware.json",
    "/main.go", "/go.mod", "/go.sum", "/package.json", "/bun.lock", "/tsconfig.json", "/content.ts", "/env.ts", "/middleware.ts", "/pages/index.tsx", "/api/tasks.go",
    "/dist/api", "/dist/sourcemaps/client.js.map", "/assets/client.js.map", "/assets/style.css.map", "/node_modules/react/package.json", "/Dockerfile", "/docker-compose.yml",
    "/__borgo/routes", "/__borgo/render",
  ]) {
    const res = await request.get(target, { maxRedirects: 0 });
    expect([target, res.status()]).toEqual([target, 404]);
    const body = await res.text();
    for (const leak of ["SESSION_SECRET", "module tasks", '"dependencies"', "package main", "defineContent", "sourcesContent", '"routes":']) {
      expect([target, leak, body.includes(leak)]).toEqual([target, leak, false]);
    }
  }
});

test("the monitors have one address each, and an address has a length", async ({ request }) => {
  expect((await request.get("/healthz")).status()).toBe(200);
  for (const target of ["/healthz/", "/healthz%2F", "/readyz/", "/metrics/", "/metrics%2F"]) {
    const res = await request.get(target, { maxRedirects: 0 });
    // an address like any other: redirected to its one spelling, refused, or no page - never the monitor's own answer
    const body = await res.text();
    expect([target, res.status() === 200 && (body.includes('"status"') || body.includes("# HELP"))]).toEqual([target, false]);
  }
  const long = await request.get(`/about?pad=${"x".repeat(9000)}`, { maxRedirects: 0 });
  expect(long.status()).toBe(414);
  expect(long.headers()["x-content-type-options"]).toBe("nosniff");
  expect((await long.text()).length).toBeLessThan(200);
  // just under the limit is a page like any other
  expect((await request.get(`/about?pad=${"x".repeat(4000)}`)).status()).toBe(200);
});

test("a name the processes state to each other is nobody's to send: the page is the same with it and without", async ({ request }) => {
  const plain = await request.get("/about");
  const forged = await request.get("/about", {
    headers: {
      "X-Borgo-Site": "other",
      "X-Borgo-Language": "xx",
      "X-Borgo-Session": "eyJ1c2VyIjoiYWRtaW4ifQ",
      "X-Borgo-Locals": "eyJhZG1pbiI6dHJ1ZX0",
      "X-Borgo-Internal": "guess",
      "X-Borgo-Shared": "1",
      "X-Forwarded-Host": "evil.example",
      "X-Real-IP": "6.6.6.6",
    },
  });
  expect(forged.status()).toBe(plain.status());
  const body = await forged.text();
  expect(body).not.toContain("evil.example");
  expect(body).not.toContain("6.6.6.6");
  // the account page is nobody's without a session, whatever a header claims
  const account = await request.get("/account", { headers: { "X-Borgo-Session": "eyJ1c2VyIjoiYWRtaW4ifQ" }, maxRedirects: 0 });
  expect(account.status()).not.toBe(200);
});
