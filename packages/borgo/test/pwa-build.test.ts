import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { NoEncoder } from "../src/images-build";
import type { PwaConfig } from "../src/pwa-app";
import { iconSize, planPwa, readPwa, pwaCss, SCREENS } from "../src/pwa-build";

const REPO = join(import.meta.dir, "../../..");
const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const png = (width: number, height = width, channels: 3 | 4 = 4) =>
  sharp({ create: { width, height, channels, background: channels === 4 ? { r: 192, g: 107, b: 69, alpha: 1 } : "#c06b45" } }).png().toBuffer();
const SHELL = '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><title>n</title></head><body><!--app--></body></html>';

async function app(shell = SHELL, withSharp = false) {
  // where sharp resolves from the repository's node_modules, or where it does not
  const dir = withSharp ? mkdtempSync(join(REPO, "node_modules", ".borgo-pwa-")) : mkdtempSync(join(tmpdir(), "borgo-pwa-build-"));
  made.push(dir);
  mkdirSync(join(dir, "public"), { recursive: true });
  writeFileSync(join(dir, "package.json"), "{}");
  writeFileSync(join(dir, "index.html"), shell);
  for (const size of [96, 192, 512]) writeFileSync(join(dir, "public", `icon-${size}.png`), await png(size));
  writeFileSync(join(dir, "public", "touch.png"), await png(180, 180, 3));
  writeFileSync(join(dir, "public", "wide.png"), await png(200, 100));
  writeFileSync(join(dir, "public", "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="#c06b45"/></svg>');
  writeFileSync(join(dir, "public", "fake.png"), "not a picture");
  return dir;
}

const base: PwaConfig = { name: "Notes", icons: ["/icon-192.png", "/icon-512.png"], maskable: "/icon-512.png", themeColor: "#c06b45", background: "#f7f0e3", phone: { icon: "/touch.png" } };
const routes = ["/", "/open", "/share", "/notes/:id"].map((pattern) => ({ pattern, file: `${pattern}.tsx` }));
const plan = async (dir: string, pwa: PwaConfig, more: object = {}, load?: () => never) => {
  const said: string[] = [];
  const planned = await planPwa(pwa, { routes, i18n: null, trailingSlash: null, themed: false, ...more }, dir, (line) => said.push(line), load);
  return { ...planned, said, json: JSON.parse(planned.manifest) };
};

describe("the manifest of pwa.ts", () => {
  test("says what a desk and a phone each read, with the sizes the files have", async () => {
    const { json, said, files } = await plan(await app(), {
      ...base,
      shortcuts: [{ name: "New note", url: "/notes/new?from=icon", icon: "/icon-96.png" }],
      share: "/share",
      desk: { titleBar: true, protocols: { "web+notes": "/open" } },
      phone: { icon: "/touch.png", orientation: "portrait" },
      manifest: { screenshots: [] },
    });
    expect(json).toEqual({
      id: "/", name: "Notes", start_url: "/", scope: "/", display: "standalone",
      display_override: ["window-controls-overlay", "standalone"],
      launch_handler: { client_mode: ["focus-existing", "auto"] },
      orientation: "portrait", background_color: "#f7f0e3", theme_color: "#c06b45",
      icons: [
        { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
      shortcuts: [{ name: "New note", url: "/notes/new?from=icon", icons: [{ src: "/icon-96.png", sizes: "96x96", type: "image/png" }] }],
      share_target: { action: "/share", method: "GET", enctype: "application/x-www-form-urlencoded", params: { title: "title", text: "text", url: "url" } },
      protocol_handlers: [{ protocol: "web+notes", url: "/open?link=%s" }],
      screenshots: [],
    });
    expect(said).toEqual([]);
    expect(files).toEqual([]);
  });

  const dead: [string, Partial<PwaConfig>, string][] = [
    ["a shortcut", { shortcuts: [{ name: "Old", url: "/drafts" }] }, 'the shortcut "Old" opens /drafts, and no page of pages/ answers /drafts'],
    ["a protocol", { desk: { protocols: { "web+notes": "/opening" } } }, 'desk.protocols["web+notes"] opens /opening'],
    ["the share target", { share: "/shared" }, "share opens /shared"],
    ["the start", { start: "/home" }, "start opens /home"],
  ];
  for (const [what, more, says] of dead) {
    test(`a page renamed under ${what} fails the build`, async () => await expect(plan(await app(), { ...base, ...more })).rejects.toThrow(says));
  }

  const badIcons: [string, Partial<PwaConfig>, string][] = [
    ["missing", { icons: ["/icon-1024.png"] }, "there is no public/icon-1024.png"],
    ["not a picture", { icons: ["/fake.png"] }, "whose bytes are not a PNG"],
    ["not a square", { icons: ["/wide.png"] }, "200 x 100 - an icon is a square"],
    ["too small for a shortcut", { shortcuts: [{ name: "x", url: "/", icon: "/touch.png" }, { name: "y", url: "/", icon: "/small.png" }] }, "there is no public/small.png"],
    ["too small for maskable", { maskable: "/icon-96.png" }, "96 px - it is at least 192"],
    ["too small for an iphone", { phone: { icon: "/icon-96.png" } }, "96 px - it is at least 180"],
  ];
  for (const [what, more, says] of badIcons) {
    test(`an icon ${what} fails the build`, async () => await expect(plan(await app(), { ...base, ...more })).rejects.toThrow(says));
  }

  test("what installs and looks wrong is said, not refused", async () => {
    const { said } = await plan(await app(), { ...base, icons: ["/logo.svg"], maskable: undefined, phone: { icon: "/icon-192.png", statusBar: "black-translucent" } });
    const all = said.join("\n");
    for (const words of ["no PNG of 192 px", "no PNG of 512 px", "no maskable icon", "192 px, and an iPhone's is 180", "alpha channel", "viewport-fit=cover"]) expect(all).toContain(words);
  });

  test("a manifest written by hand beside it is refused, in public/ and in index.html", async () => {
    const dir = await app();
    writeFileSync(join(dir, "public", "manifest.webmanifest"), "{}");
    await expect(plan(dir, base)).rejects.toThrow("public/manifest.webmanifest is one written by hand");
    await expect(plan(await app(SHELL.replace("<title>", '<link href="/m.json" rel="manifest"><title>')), base)).rejects.toThrow("take <link rel=\"manifest\"> out of index.html");
    // one in a comment is no link
    expect((await plan(await app(SHELL.replace("<title>", '<!-- <link rel="manifest"> --><title>')), base)).json.name).toBe("Notes");
  });
});

test("a pwa.ts the app had for something else is left alone, and never run", async () => {
  const dir = await app();
  expect(await readPwa(dir)).toBeNull();
  writeFileSync(join(dir, "pwa.ts"), 'throw new Error("run");');
  expect(await readPwa(dir)).toBeNull();
  writeFileSync(join(dir, "pwa.ts"), "export const app = 1; // definePwa, under another name");
  await expect(readPwa(dir)).rejects.toThrow("pwa.ts must export const pwa = definePwa");
});

describe("the head of pwa.ts", () => {
  test("carries the tags the app's own document has not", async () => {
    const { head } = await plan(await app(SHELL.replace("<title>", '<meta name="theme-color" content="#fff"><title>')), { ...base, name: 'N & "B"', themeColor: { light: "#ffffff", dark: "#000000" } });
    expect(head).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    expect(head).toContain('<link rel="apple-touch-icon" href="/touch.png">');
    expect(head).toContain('content="N &amp; &quot;B&quot;"');
    expect(head).not.toContain("theme-color");
  });

  test("a colour for each scheme, which follows theme.ts where there is one", async () => {
    const themeColor = { light: "#ffffff", dark: "#000000" };
    const { head } = await plan(await app(), { ...base, themeColor });
    expect(head).toContain('<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#000000">');
    expect(head).not.toContain("MutationObserver");
    expect((await plan(await app(), { ...base, themeColor }, { themed: true })).head).toContain("MutationObserver");
  });

  test("the title bar's room is declared only for an app that draws it", () => {
    expect(pwaCss(base)).toBe(":root{--safe-top:env(safe-area-inset-top,0px);--safe-right:env(safe-area-inset-right,0px);--safe-bottom:env(safe-area-inset-bottom,0px);--safe-left:env(safe-area-inset-left,0px)}");
    expect(pwaCss({ ...base, desk: { titleBar: true } })).toContain("--titlebar:env(titlebar-area-height,0px)");
  });
});

describe("an iphone's pictures", () => {
  test("are drawn from the icon and the splash, once", async () => {
    const dir = await app(SHELL, true);
    const pwa: PwaConfig = { ...base, phone: { splash: "/logo.svg" } };
    const { files, head } = await plan(dir, pwa);
    expect(files).toHaveLength(SCREENS.length + 1);
    const touch = files.find((f) => f.name.startsWith("apple-touch-icon-"))!;
    expect(iconSize(touch.bytes, touch.name)).toMatchObject({ width: 180, height: 180, alpha: false });
    for (const [w, h, ratio] of SCREENS) {
      const link = new RegExp(`device-width:${w}px\\) and \\(device-height:${h}px\\) and \\(-webkit-device-pixel-ratio:${ratio}\\)[^>]*href="/assets/([^"]+)"`).exec(head)!;
      const file = files.find((f) => f.name === link[1])!;
      expect(iconSize(file.bytes, file.name)).toMatchObject({ width: w * ratio, height: h * ratio });
    }
    const kept = readdirSync(join(dir, ".borgo", "cache", "pwa")).length;
    expect((await plan(dir, pwa)).files.map((f) => f.name)).toEqual(files.map((f) => f.name));
    expect(readdirSync(join(dir, ".borgo", "cache", "pwa"))).toHaveLength(kept);
  }, 60_000);

  test("without sharp: a splash asked for is refused, an icon is said", async () => {
    const dir = await app();
    const none = () => {
      throw new NoEncoder();
    };
    await expect(plan(dir, { ...base, phone: { splash: "/logo.svg" } }, {}, none)).rejects.toThrow("bun add -d sharp");
    const { said, head } = await plan(dir, { ...base, phone: undefined }, {}, none);
    expect(said.join("\n")).toContain("name one of 180 px in phone.icon");
    expect(head).not.toContain('rel="apple-touch-icon"');
    expect(existsSync(join(dir, ".borgo"))).toBe(false);
  });
});
