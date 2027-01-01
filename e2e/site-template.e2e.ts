import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remove } from "./page";

// The site template of create-borgo, scaffolded, installed against this
// checkout (the package packed as npm would ship it, the go module
// replaced), built for production and started: what a new site is on day
// zero, through the go front. Its own project and ports, so the example's
// server is not involved. Once with each answer to `use intarsio`.

const repo = process.cwd();
const run = (cmd: string[], cwd: string, env: Record<string, string> = {}) => {
  const proc = spawnSync(cmd[0]!, cmd.slice(1), { windowsHide: true, cwd, encoding: "utf8", shell: process.platform === "win32", env: { ...process.env, ...env }, timeout: 600_000 });
  if (proc.status !== 0) throw new Error(`${cmd.join(" ")} in ${cwd} exited ${proc.status}:\n${proc.stdout}\n${proc.stderr}`);
  return proc.stdout;
};

for (const [engine, port] of [["intarsio", 3470], ["react", 3472]] as const) {
  test.describe(engine, () => {
    // not isr.e2e.ts's 3420: this project runs beside the app specs, and the
    // restart test of isr can start while this server still holds the port
    const base = `http://127.0.0.1:${port}`;
    let work = "";
    let server: ChildProcess | undefined;

    test.beforeAll(async () => {
      test.setTimeout(900_000);
      work = mkdtempSync(join(tmpdir(), "borgo-site-e2e-"));
      run(["bun", "pm", "pack", "--destination", work], join(repo, "packages", "borgo"));
      const tgz = readdirSync(work).find((f) => f.endsWith(".tgz"))!;
      run(["bun", join(repo, "packages", "create-borgo", "src", "cli.ts"), "site-e2e", "--template", "site", engine === "intarsio" ? "--intarsio" : "--no-intarsio", "--no-git", "--no-install"], work);
      const app = join(work, "site-e2e");
      appendFileSync(join(app, "go.mod"), `\nreplace github.com/LuigiDavideMicca/borgo/v2 => ${repo.replaceAll("\\", "/")}\n`);
      const pkgPath = join(app, "package.json");
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      pkg.dependencies["borgo-framework"] = `file:${join(work, tgz).replaceAll("\\", "/")}`;
      writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
      run(["bun", "install"], app);
      run(["go", "mod", "tidy"], app);
      run(["bun", "run", "build"], app);
      // the two ports behind the front are free ones, a fixed one may be another program's; both held until both are known
      const probes = await Promise.all([0, 1].map(() => new Promise<Server>((done) => {
        const probe = createServer().listen(0, "127.0.0.1", () => done(probe));
      })));
      const [apiPort, renderPort] = probes.map((probe) => String((probe.address() as AddressInfo).port));
      await Promise.all(probes.map((probe) => new Promise((done) => probe.close(done))));
      const log = openSync(join(work, "server.log"), "a");
      server = spawn("bun", ["run", "start"], {
        cwd: app,
        shell: process.platform === "win32",
        stdio: ["ignore", log, log],
        // loopback only, high ports of its own; BORGO_ORIGIN from the scaffold's .env
        env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: apiPort, BORGO_RENDER_PORT: renderPort },
      });
      const deadline = Date.now() + 120_000;
      for (;;) {
        try {
          if ((await fetch(`${base}/readyz`)).ok) break;
        } catch {}
        if (Date.now() > deadline) throw new Error(`the site never became ready:\n${readFileSync(join(work, "server.log"), "utf8")}`);
        await new Promise((r) => setTimeout(r, 500));
      }
    });

    test.afterAll(async () => {
      if (server?.pid) {
        if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
        else server.kill("SIGTERM");
        await new Promise((r) => setTimeout(r, 1_000));
      }
      await remove(work);
    });

    test("the home page renders painted in the default, with no script in the head", async ({ request }) => {
      const res = await request.get(`${base}/`);
      expect(res.status()).toBe(200);
      const html = await res.text();
      expect(html).toMatch(/<html lang="en" data-theme="system" style="color-scheme:light dark">/);
      expect(html).toContain("<h1>site-e2e</h1>");
      // the image made at build, as a picture of the formats
      expect(html).toMatch(/<picture><source type="image\/avif" srcSet="\/assets\/[^"]+\.avif /);
      // the font of fonts.ts, linked and preloaded
      expect(html).toMatch(/<link rel="preload" href="\/assets\/[^"]+\.woff2" as="font"/);
      // the head runs nothing; the only script is the one that wakes the toggle
      expect(html.slice(0, html.indexOf("</head>"))).not.toContain("<script");
      const entries = [...html.replace(/<!--[^]*?-->/g, "").matchAll(/<script\b[^>]*>/g)].map((m) => m[0]).filter((tag) => tag.includes(" src="));
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatch(
        engine === "intarsio"
          ? /^<script type="module" src="\/assets\/b-index-[\w-]+\.js" nonce="[^"]+">$/
          : /^<script nonce="[^"]+" type="module" src="\/assets\/islands-client-[^"]+\.js" data-borgo-loader="\w+">$/,
      );
      expect(html).not.toContain("__PROPS__");
      // the card, the feed and the description in the head, under BORGO_ORIGIN
      expect(html).toContain('<meta property="og:image" content="http://localhost:3000/og.png"');
      expect(html).toContain('href="http://localhost:3000/feed.xml"');
    });

    test("a cached page is one copy per theme, each painted from its first byte", async ({ request }) => {
      const dark = { Cookie: "borgo_theme=dark" };
      const first = await request.get(`${base}/about`, { headers: dark });
      expect(await first.text()).toContain('data-theme="dark" style="color-scheme:dark"');
      expect(first.headers()["vary"]).toContain("Cookie");
      const again = await request.get(`${base}/about`, { headers: dark });
      expect(again.headers()["x-borgo-cache"]).toBe("hit");
      expect(await again.text()).toContain('data-theme="dark"');
      // a visitor without the cookie is not handed the dark copy
      const plain = await request.get(`${base}/about`);
      expect(await plain.text()).toContain('data-theme="system"');
      // nor one whose cookie says something else, nor one with a session riding along
      for (const cookie of ["borgo_theme=sepia", "borgo_theme=light; borgo_session=forged"]) {
        const html = await (await request.get(`${base}/about`, { headers: { Cookie: cookie } })).text();
        expect(html, cookie).toContain(cookie.startsWith("borgo_theme=light") ? 'data-theme="light"' : 'data-theme="system"');
      }
    });

    test("a post, its card, the sitemap, robots.txt and the feed answer", async ({ request }) => {
      const post = await (await request.get(`${base}/blog/hello`)).text();
      expect(post).toContain("<h1>Hello, world</h1>");
      expect(post).toContain('<meta property="og:image" content="http://localhost:3000/og/blog/hello.png"');
      // what borgo check --strict asks of every page: its canonical address,
      // under BORGO_ORIGIN, and a title for a shared link's preview
      expect(post).toContain('<link rel="canonical" href="http://localhost:3000/blog/hello"');
      expect(post).toContain('<meta property="og:title" content="Hello, world');
      expect(await (await request.get(`${base}/`)).text()).toContain('<link rel="canonical" href="http://localhost:3000/"');
      const card = await request.get(`${base}/og/blog/hello.png`);
      expect(card.status()).toBe(200);
      expect(card.headers()["content-type"]).toBe("image/png");
      const png = await card.body();
      expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
      expect((await request.get(`${base}/og.png`)).status()).toBe(200);

      const sitemap = await (await request.get(`${base}/sitemap.xml`)).text();
      for (const path of ["/", "/about", "/blog", "/blog/hello", "/blog/what-is-here"]) {
        expect(sitemap).toContain(`<loc>http://localhost:3000${path}</loc>`);
      }
      expect(await (await request.get(`${base}/robots.txt`)).text()).toContain("Sitemap: http://localhost:3000/sitemap.xml");
      const feed = await request.get(`${base}/feed.xml`);
      expect(feed.headers()["content-type"]).toContain("application/atom+xml");
      expect(await feed.text()).toContain("<title>Hello, world</title>");
      expect((await request.get(`${base}/blog/nothing-here`)).status()).toBe(404);
    });

    test.describe("without javascript", () => {
      test.use({ javaScriptEnabled: false });

      test("the toggle is a form: a button posts it and the page comes back painted", async ({ page, context }) => {
        await page.goto(`${base}/blog`);
        await expect(page.locator("html")).toHaveAttribute("data-theme", "system");
        await page.getByRole("button", { name: "Dark" }).click();
        await page.waitForURL(`${base}/blog`);
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        await expect(page.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
        expect((await context.cookies()).find((c) => c.name === "borgo_theme")?.value).toBe("dark");
      });
    });

    test("with javascript the island repaints in place, and the next page is rendered in the choice", async ({ page }) => {
      await page.goto(`${base}/`);
      // hydrated: react has taken the toggle's own button
      await page.waitForFunction(() => {
        const button = [...document.querySelectorAll("button")].find((one) => one.textContent === "Light");
        return button !== undefined && Object.keys(button).some((key) => key.startsWith("__reactFiber"));
      });
      let navigated = false;
      page.on("framenavigated", () => (navigated = true));
      await page.getByRole("button", { name: "Light" }).click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await expect(page.getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "true");
      expect(navigated).toBe(false);
      expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toBe("light");
      await page.goto(`${base}/about`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    });
  });
}
