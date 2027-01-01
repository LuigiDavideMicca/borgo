// Looks for words that something stands on: text over text, a picture or a
// panel over text, a label of a drawing over a house or a way, a control that
// is covered, text cut off by its box. Run by hand against a running site, not
// by bun test, because it needs a browser:
//
//   node scripts/overlaps.mjs --lib <folder of playwright-core> --url http://127.0.0.1:4310
//     [--browser chromium|firefox|webkit] [--pages /,/docs] [--sizes 390x844,1536x730]
//     [--themes light,dark] [--shots <folder>]
//
// It compares boxes, and inside a drawing the drawn shapes themselves, in
// every state of the page. It ends with 1 when it found something.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const args = Object.fromEntries(process.argv.slice(2).join("\n").split(/^--/m).filter(Boolean).map((a) => a.trim().split("\n")));
const SIZES = (args.sizes ?? "360x740,390x844,768x1024,820x1180,1024x700,1280x620,1366x768,1440x900,1536x730,1920x950,2560x1300").split(",").map((s) => s.split("x").map(Number));
const THEMES = (args.themes ?? "light,dark").split(",");
const PAGES = (args.pages ?? "/").split(",");
const playwright = createRequire(import.meta.url)(resolve(args.lib ?? process.env.PLAYWRIGHT_CORE ?? "playwright-core"));

/** runs in the page: everything that is wrong with it as it stands */
function look({ home }) {
  const found = [];
  const say = (kind, words, detail) => found.push(`${kind}: "${words.replace(/\s+/g, " ").trim().slice(0, 48)}" ${detail}`);
  const name = (e) => {
    const c = typeof e.className === "string" ? e.className : e.className?.baseVal;
    return `${e.localName}${e.id ? `#${e.id}` : ""}${c ? `.${c.trim().split(/\s+/).join(".")}` : ""}`;
  };
  const meet = (a, b, by = 1.5) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > by && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > by;
  const box = (l, t, r, b) => ({ left: l, top: t, right: r, bottom: b });
  const at = (r) => `at ${Math.round(r.left)},${Math.round(r.top + scrollY)} (${Math.round(r.right - r.left)}x${Math.round(r.bottom - r.top)})`;
  const shown = (e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  // where a scroller or a clipping box lets a thing be seen
  const window_ = (e) => {
    let clip = box(-1e6, -1e6, 1e6, 1e6);
    let scrolls = false;
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.overflowX === "visible" && s.overflowY === "visible") continue;
      const r = p.getBoundingClientRect();
      if (s.overflowX !== "visible") (clip.left = Math.max(clip.left, r.left)), (clip.right = Math.min(clip.right, r.right));
      if (s.overflowY !== "visible") (clip.top = Math.max(clip.top, r.top)), (clip.bottom = Math.min(clip.bottom, r.bottom));
      if (/auto|scroll/.test(s.overflowX + s.overflowY)) scrolls = true;
      if (s.position === "fixed") break;
    }
    return { clip, scrolls };
  };
  const cutTo = (r, c) => box(Math.max(r.left, c.left), Math.max(r.top, c.top), Math.min(r.right, c.right), Math.min(r.bottom, c.bottom));

  // ---- every line of text on the page, as the box its letters fill
  const texts = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    const e = node.parentElement;
    if (!node.data.trim() || e.closest("script,style,noscript,.sr,.skip,[popover]:not(:popover-open):not(nav)") || !shown(e)) continue;
    if (getComputedStyle(e).textIndent !== "0px" && e.closest(".theme")) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const { clip, scrolls } = window_(e);
    const inSvg = e.namespaceURI.endsWith("svg");
    for (const raw of inSvg ? [e.getBoundingClientRect()] : range.getClientRects()) {
      if (raw.width < 1 || raw.height < 1) continue;
      // a line's box is taller than its letters
      const trim = raw.height * (inSvg ? 0.12 : 0.2);
      const letters = box(raw.left, raw.top + trim, raw.right, raw.bottom - trim);
      const seen = cutTo(letters, clip);
      const gone = seen.right <= seen.left || seen.bottom <= seen.top;
      if (!scrolls && (gone || letters.left < clip.left - 1 || letters.right > clip.right + 1 || letters.top < clip.top - 1 || letters.bottom > clip.bottom + 1)) say("cut off", node.data, at(raw));
      else if (home && scrolls && e.closest("pre") && letters.right > e.closest("pre").getBoundingClientRect().right + 1 && letters.left >= clip.left) say("cut off", node.data, `runs out of its box ${at(raw)}`);
      if (!e.closest("header.nav, .prose pre") && (raw.left < -1 || raw.right > document.documentElement.clientWidth + 1) && !scrolls) say("cut off", node.data, `runs out of the window ${at(raw)}`);
      if (!gone) texts.push({ e, words: node.data, r: seen, fixed: !!e.closest(".nav-links:popover-open, header.nav"), inSvg });
    }
  }
  // the header follows the reader, and an open menu lies over the page: each is
  // only compared with itself
  const layer = (e) => e.closest(":popover-open, .search-veil, dialog[open]") ?? (e.closest("header.nav:not([data-over])") || null);
  const related = (a, b) => a.contains(b) || b.contains(a);
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const [a, b] = [texts[i], texts[j]];
      if (a.e === b.e || !meet(a.r, b.r) || layer(a.e) !== layer(b.e)) continue;
      say("text on text", a.words, `and "${b.words.trim().slice(0, 40)}" ${at(a.r)}`);
    }
  }

  // ---- panels, pictures, buttons: anything opaque that is not around the text
  const opaque = [];
  for (const e of document.querySelectorAll("body *")) {
    if (e.closest("svg,.scene") || !shown(e) || e.closest("[popover]:not(:popover-open):not(nav)")) continue;
    const s = getComputedStyle(e);
    const alpha = /rgba?\(/.test(s.backgroundColor) ? (s.backgroundColor.match(/[\d.]+/g)[3] ?? 1) : s.backgroundColor === "transparent" ? 0 : 1;
    const picture = /^(img|video|canvas|iframe)$/.test(e.localName);
    if (!picture && +alpha < 0.25 && s.backgroundImage === "none" && !/^(input|textarea|select)$/.test(e.localName)) continue;
    const { clip } = window_(e);
    // one box for each line of an inline element
    for (const raw of s.display === "inline" ? e.getClientRects() : [e.getBoundingClientRect()]) {
      const r = cutTo(raw, clip);
      if (r.right - r.left > 2 && r.bottom - r.top > 2) opaque.push({ e, r });
    }
  }
  for (const t of texts) {
    for (const o of opaque) {
      if (related(o.e, t.e) || !meet(t.r, o.r) || layer(t.e) !== layer(o.e)) continue;
      // a field's words are drawn by the field; a line's own mark lies under it
      const inline = getComputedStyle(o.e).display === "inline";
      if (inline && o.e.parentElement === t.e.parentElement && !meet(t.r, o.r, 6)) continue;
      say("covered text", t.words, `by ${name(o.e)} ${at(t.r)}`);
    }
  }

  // a panel on a button, whether or not it reaches the button's words
  for (const a of opaque) {
    if (!a.e.matches("a,button,input,label")) continue;
    for (const b of opaque) {
      if (a.e === b.e || related(a.e, b.e) || layer(a.e) !== layer(b.e) || !meet(a.r, b.r)) continue;
      if (a.e.closest("label")?.contains(b.e)) continue;
      say("panel on a control", a.e.textContent || a.e.name || "", `${name(b.e)} over ${name(a.e)} ${at(a.r)}`);
    }
  }

  // ---- drawings. The sky alone is a ground to write on ([data-ground])
  const drawings = [...document.querySelectorAll("svg.cut")].filter((s) => shown(s) && !s.matches(".sky,.grain,[data-ground]"));
  const HOUSE = /^(w|d|r|q|y|z|b|c|i|t|v)$/;
  const shapesOf = (svg) =>
    (svg.shapes_ = svg.look_ === found ? svg.shapes_ : ((svg.look_ = found), [...svg.querySelectorAll("path[class],circle[class],rect")]
      .filter((p) => !p.closest("defs"))
      .map((p) => ({ p, r: p.getBoundingClientRect(), back: p.getScreenCTM().inverse() }))));
  const under = (shape, r, margin = 0) => {
    if (!meet(box(r.left - margin, r.top - margin, r.right + margin, r.bottom + margin), shape.r, 0)) return false;
    const line = shape.p.classList.contains("road");
    for (let i = 0; i <= 12; i++) {
      for (let j = 0; j <= 4; j++) {
        const q = new DOMPoint(r.left - margin + ((r.right - r.left + 2 * margin) * i) / 12, r.top - margin + ((r.bottom - r.top + 2 * margin) * j) / 4).matrixTransform(shape.back);
        if (line ? near(shape, q) : shape.p.isPointInFill(q)) return true;
      }
    }
    return false;
  };
  // the way is a row of dots: what counts is the line they stand on
  const pointsOf = (shape) => {
    if (shape.points) return shape.points;
    const all = shape.p.getTotalLength();
    shape.points = Array.from({ length: Math.ceil(all / 5) + 1 }, (_, i) => shape.p.getPointAtLength(Math.min(all, i * 5)));
    return shape.points;
  };
  const near = (shape, q) => pointsOf(shape).some((p) => Math.hypot(p.x - q.x, p.y - q.y) < 9);
  for (const svg of drawings) {
    const { clip } = window_(svg);
    const own = cutTo(svg.getBoundingClientRect(), clip);
    const scene = svg.matches(".land,.sun,.plan");
    for (const t of texts) {
      if (svg.contains(t.e) || layer(t.e)) continue;
      if (!scene) {
        if (meet(t.r, own)) say("picture over text", t.words, `by ${name(svg)} ${at(t.r)}, picture from ${Math.round(own.top + scrollY)}`);
        continue;
      }
      // on a panel of its own, a word is off the drawing
      if (opaque.some((o) => o.e.contains(t.e) && !o.e.contains(svg) && o.r.left <= t.r.left && o.r.right >= t.r.right && o.r.top <= t.r.top && o.r.bottom >= t.r.bottom)) continue;
      const r = cutTo(t.r, clip);
      if (r.right <= r.left || r.bottom <= r.top) continue;
      const hit = shapesOf(svg).find((s) => shown(s.p) && under(s, r));
      if (hit) say("drawing under text", t.words, `${name(svg)} ${name(hit.p)} ${at(t.r)}`);
    }
    // the drawing's own words: clear of its houses, its trees and its ways
    const labels = [...svg.querySelectorAll(".tag,.sign,.stop")].filter((g) => shown(g) && !(g.matches(".sign") && !g.querySelector("text")));
    for (const g of labels) {
      const parts = g.matches(".sign") ? [...g.querySelectorAll("text,circle")].filter((x) => shown(x) && !x.closest(".stop")) : [g.querySelector("rect,circle") ?? g];
      for (const part of parts) {
        const raw = part.getBoundingClientRect();
        if (raw.width < 1) continue;
        const words = part.localName === "text" ? part.textContent : g.textContent;
        const r = part.localName === "text" ? box(raw.left, raw.top + raw.height * 0.12, raw.right, raw.bottom - raw.height * 0.12) : raw;
        if (r.left < clip.left - 1 || r.right > clip.right + 1 || r.left < 0 || r.right > innerWidth || r.bottom > clip.bottom + 1 || r.top < clip.top - 1) say("label cut off", words, at(r));
        for (const s of shapesOf(svg)) {
          if (g.contains(s.p) || !shown(s.p)) continue;
          const kind = s.p.classList[0];
          if (kind === "road" ? under(s, r, 2) : HOUSE.test(kind) && under(s, r)) {
            say("label on drawing", words, `${kind === "road" ? "a way" : `a piece of a building (${kind})`} ${at(r)}`);
            break;
          }
        }
        for (const h of labels) if (h !== g && !related(h, g) && meet(r, (h.querySelector("rect,circle,text") ?? h).getBoundingClientRect(), 0)) say("label on label", words, `and "${h.textContent}"`);
        const px = part.localName === "text" ? raw.height : (g.querySelector("text")?.getBoundingClientRect().height ?? 99);
        if (px < 12) say("label too small", words, `${px.toFixed(1)} px high`);
      }
    }
    // a way goes between the houses, to a door
    for (const s of shapesOf(svg)) {
      if (!s.p.classList.contains("road") || !shown(s.p)) continue;
      const through = new Set();
      for (const q of pointsOf(s)) for (const h of shapesOf(svg)) if (/^(w|d|r|q|y|z|b|c)$/.test(h.p.classList[0]) && !h.p.closest(".stands") && h.p.isPointInFill(new DOMPoint(q.x, q.y))) through.add(`${Math.round(q.x / 10) * 10},${Math.round(q.y / 10) * 10}`);
      if (through.size) say("way through a house", name(s.p), [...through].slice(0, 6).join(" "));
    }
  }

  // ---- the first scene fits the window
  const hero = document.querySelector(".hero");
  if (hero && innerHeight >= 600 && hero.getBoundingClientRect().bottom + scrollY > innerHeight + 1) say("taller than the window", "hero", `${Math.round(hero.getBoundingClientRect().height)} in ${innerHeight}`);
  if (document.documentElement.scrollWidth > innerWidth) say("scrolls sideways", "page", `${document.documentElement.scrollWidth} in ${innerWidth}`);
  return found;
}

/** runs in the page: controls that something else would take the click of */
async function press() {
  const found = [];
  const shown = (e) => e.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
  for (const c of document.querySelectorAll("a[href],button,input,summary,select,textarea")) {
    if (!shown(c) || c.closest(".skip,.sr,[popover]:not(:popover-open):not(nav)")) continue;
    c.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const rects = [...c.getClientRects()].filter((r) => r.width > 4 && r.height > 4);
    for (const r of rects.slice(0, 1)) {
      const spots = { centre: [0.5, 0.5], left: [0.04, 0.5], right: [0.96, 0.5], top: [0.5, 0.1], bottom: [0.5, 0.9] };
      for (const [where, [fx, fy]] of Object.entries(spots)) {
        const [x, y] = [r.left + r.width * fx, r.top + r.height * fy];
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        const top = document.elementFromPoint(x, y);
        const label = c.labels?.[0] ?? c.closest("label");
        if (top && (c.contains(top) || top.contains(c) || label?.contains(top))) continue;
        const words = (c.getAttribute("aria-label") || c.textContent || c.name || "").trim().slice(0, 40);
        found.push(`covered control: "${words}" at its ${where} by ${top ? `${top.localName}.${top.className?.baseVal ?? top.className}` : "nothing"}`);
        break;
      }
    }
  }
  scrollTo({ top: 0, behavior: "instant" });
  return found;
}

const all = new Map();
const browser = await playwright[args.browser ?? "chromium"].launch({ headless: true });
if (args.shots) mkdirSync(args.shots, { recursive: true });
let looks = 0;
for (const path of PAGES) {
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: "reduce", bypassCSP: true });
      const page = await context.newPage();
      await page.goto((args.url ?? "http://127.0.0.1:4310") + path, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      const home = path === "/";
      const check = async (state, { keys = false, shot = ".hero" } = {}) => {
        looks++;
        const found = [...(await page.evaluate(look, { home })), ...(keys ? await page.evaluate(press) : [])];
        for (const line of found) {
          const where = `${path} ${width}x${height} ${theme} ${state}`;
          // one line for a fault, and every place it was seen in
          const key = line.replace(/ at -?\d+,-?\d+ \(\d+x\d+\)/, "").replace(/(from|in) \d+$/, "");
          if (!all.has(key)) all.set(key, { line, at: [] });
          all.get(key).at.push(where);
        }
        if (args.shots) {
          const file = join(args.shots, `${path.replace(/\W+/g, "-").replace(/^-|-$/g, "") || "home"}-${width}x${height}-${theme}-${state.replace(/\W+/g, "-")}.png`);
          // a browser takes no picture taller than this
          const tall = await page.evaluate(() => document.documentElement.scrollHeight > 16000);
          if (shot === "page") await page.screenshot(tall ? { path: file, fullPage: true, clip: { x: 0, y: 0, width, height: 12000 } } : { path: file, fullPage: true });
          else if (shot === "window") await page.screenshot({ path: file });
          else if (shot) await page.locator(shot).first().screenshot({ path: file });
        }
      };
      const tick = (selector, on = true) => page.locator(selector).first().evaluate((e, on) => e.checked !== on && e.click(), on);
      await check("as it opens", { keys: true, shot: "page" });
      const menu = page.locator(".burger");
      if (await menu.isVisible()) {
        await menu.click();
        await page.waitForTimeout(150);
        await check("menu open", { shot: "window" });
        await page.keyboard.press("Escape");
      }
      if (home) {
        await tick(".joints input");
        await page.waitForTimeout(150);
        await check("joints open", { keys: true, shot: "page" });
        await tick(".joints input", false);
        for (const story of [1, 2]) {
          await tick(`.follow input[value="${story}"]`);
          await page.waitForTimeout(100);
          await check(`story ${story + 1}`, { keys: story === 2, shot: ".follow" });
        }
        const send = page.locator(".gate-form button");
        await send.click();
        await page.waitForFunction(() => document.querySelector('.gate-answer[data-state="bad"]'));
        await check("form refused", { shot: ".follow" });
        // the form answers a few times a minute, so the good answer is asked for once a theme
        if (theme === THEMES[0]) {
          await page.locator(".gate-form input").nth(0).fill("Olga");
          await page.locator(".gate-form input").nth(1).fill("the next valley");
          await send.click();
          const answered = await page.waitForFunction(() => document.querySelector('.gate-answer[data-state="ok"]'), null, { timeout: 4000 }).catch(() => null);
          await check(answered ? "form accepted" : "form asked too often", { shot: ".follow" });
        }
        await page.evaluate(() => document.querySelectorAll(".place details").forEach((d) => (d.open = true)));
        await tick(".rename input");
        await page.waitForTimeout(100);
        await check("groups open", { keys: true, shot: ".walls" });
        await context.close();
        continue;
      }
      // what can be tried on "New in 2.0" and on "Intarsio"
      const choices = await page.locator('main input[name="who"], main input[name="customer"]').count();
      for (let i = 0; i < choices; i++) {
        const input = page.locator('main input[name="who"], main input[name="customer"]').nth(i);
        const state = await input.evaluate((e) => (e.click(), `${e.name} ${e.value}`));
        await page.waitForTimeout(80);
        await check(state, { shot: null });
        if (state.startsWith("who")) {
          await tick('main input[name="down"]');
          await check(`${state}, the database down`, { shot: null });
          await tick('main input[name="down"]', false);
        }
      }
      const pieces = page.locator(".fit button:not(.ghost)");
      if (await pieces.count()) {
        await pieces.first().scrollIntoViewIfNeeded();
        for (let i = 0; i < (await pieces.count()); i++) await pieces.nth(i).click({ timeout: 6000 }).catch(() => {});
        await page.waitForTimeout(1500);
        await check("every piece put", { keys: true, shot: "page" });
      }
      const cut = page.locator(".line .btn.primary");
      if (await cut.count()) {
        await cut.scrollIntoViewIfNeeded();
        await cut.click({ timeout: 12000 });
        await page.waitForTimeout(300);
        await check("line cut", { shot: null });
        await page.waitForFunction(() => !document.querySelector(".line .btn.primary").disabled, null, { timeout: 15000 });
        await check("line back", { shot: null });
      }
      const woods = page.locator("button[aria-pressed]:not(.theme button)");
      // disabled until React is here, and React comes when they are near
      if (await woods.count()) await woods.first().evaluate((e) => e.scrollIntoView({ block: "center", behavior: "instant" }));
      for (let i = 0; i < (await woods.count()); i++) {
        await woods.nth(i).click({ timeout: 6000 });
        await page.waitForTimeout(80);
        await check(`wood ${i + 1}`, { shot: null });
      }
      for (const [button, state] of [[".doc-open.pages", "pages open"], [".doc-open.here", "contents open"], [".search-open", "search open"]]) {
        const opener = page.locator(button).first();
        if (!(await opener.count()) || !(await opener.isVisible())) continue;
        await opener.click();
        if (state === "search open") await page.waitForSelector("#search-list a", { timeout: 4000 });
        await page.waitForTimeout(150);
        await check(state, { shot: "window" });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(100);
      }
      if (await page.locator("main details, .doc-side details").count()) {
        await page.evaluate(() => document.querySelectorAll("main details, .doc-side details").forEach((d) => (d.open = true)));
        await check("details open", { shot: "page" });
      }
      await context.close();
    }
  }
}
await browser.close();
for (const { line, at } of all.values()) console.log(`${line}\n    ${at.length} times, first ${at[0]}`);
console.log(`${args.browser ?? "chromium"}: ${looks} looks, ${all.size} faults`);
process.exitCode = all.size ? 1 : 0;
