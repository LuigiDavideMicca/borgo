import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createContext, createElement, Fragment, useContext, useSyncExternalStore } from "react";
import { preload } from "react-dom";
import { renderToString } from "react-dom/server";
import { registerCsrf, registerImageRuntime } from "../src/internal";
import { Image, artMediaRefusal, focusPosition, type StaticImage } from "../src/images";

const record = (name: string, width: number, height: number): StaticImage => {
  const candidates = [64, 640, width].map((w) => [`/assets/${name}-${w}-abcdefgh.jpg`, w] as const);
  return {
    src: `/assets/${name}-${width}-abcdefgh.jpg`,
    width,
    height,
    sources: [
      { type: "image/avif", candidates: candidates.map(([u, w]) => [u.replace(".jpg", ".avif"), w] as const) },
      { type: "image/webp", candidates: candidates.map(([u, w]) => [u.replace(".jpg", ".webp"), w] as const) },
      { type: "image/jpeg", candidates },
    ],
  };
};
const wide = record("wide", 1600, 900);
const tall = record("tall", 800, 1200);
const square = record("square", 900, 900);

beforeAll(() => registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload }));
afterEach(() => registerImageRuntime(null));

const render = (props: Record<string, unknown>) => renderToString(createElement(Image as never, props as never));
const tags = (html: string, name: string) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g"))].map((m) => m[0]);

describe("art direction: another picture for another screen", () => {
  test("each entry is a source per format with its media and its own box, ahead of the default's", () => {
    const html = render({ src: wide, alt: "", sizes: "100vw", art: [{ media: "(max-width: 40rem)", src: tall }] });
    const sources = tags(html, "source");
    // three of the phone's, then the default's avif and webp: the first that matches wins
    expect(sources).toHaveLength(5);
    for (const [i, type] of ["image/avif", "image/webp", "image/jpeg"].entries()) {
      expect(sources[i]).toContain('media="(max-width: 40rem)"');
      expect(sources[i]).toContain(`type="${type}"`);
      expect(sources[i]).toContain("/assets/tall-");
      expect(sources[i]).toContain('width="800"');
      expect(sources[i]).toContain('height="1200"');
      expect(sources[i]).toContain('sizes="100vw"');
    }
    expect(sources[3]).not.toContain("media=");
    expect(sources[3]).toContain("/assets/wide-");
    // the default's sources say their box too, since the img's is not the phone's
    expect(sources[3]).toContain('width="1600"');
    const img = tags(html, "img")[0]!;
    expect(img).toContain("/assets/wide-");
    expect(img).toContain('width="1600"');
  });

  test("without art nothing changes: the sources carry no width, as in 1.7", () => {
    const html = render({ src: wide, alt: "", sizes: "100vw" });
    expect(tags(html, "source")).toHaveLength(2);
    expect(tags(html, "source").join("")).not.toMatch(/width=|media=/);
    expect(render({ src: wide, alt: "", sizes: "100vw", art: [] })).toBe(html);
  });

  test("an entry's own width, height and sizes; one alone keeps its picture's proportions", () => {
    const html = render({ src: wide, alt: "", sizes: "50vw", art: [{ media: "(max-width: 40rem)", src: tall, width: 400, sizes: "100vw" }] });
    const first = tags(html, "source")[0]!;
    expect(first).toContain('width="400"');
    expect(first).toContain('height="600"');
    expect(first).toContain('sizes="100vw"');
    // fixed: 1x and 2x of the entry's width
    const fixed = tags(render({ src: wide, alt: "", width: 320, art: [{ media: "(max-width: 40rem)", src: tall, width: 400 }] }), "source")[0]!;
    expect(fixed).toContain("/assets/tall-640-abcdefgh.avif 1x, /assets/tall-800-abcdefgh.avif 2x");
  });

  test("priority preloads one picture per screen: each entry where it wins, the default where none does", () => {
    const html = render({
      src: wide,
      alt: "",
      sizes: "100vw",
      priority: true,
      art: [
        { media: "(max-width: 40rem)", src: tall },
        { media: "(max-width: 60rem)", src: square },
      ],
    });
    const links = tags(html, "link");
    expect(links).toHaveLength(3);
    expect(links[0]).toContain('media="(max-width: 40rem)"');
    expect(links[0]).toContain("/assets/tall-");
    // the second only where the first does not match: a phone fetches one file, not two
    expect(links[1]).toContain('media="(not (max-width: 40rem)) and (max-width: 60rem)"');
    expect(links[1]).toContain("/assets/square-");
    expect(links[2]).toContain('media="(not (max-width: 40rem)) and (not (max-width: 60rem))"');
    expect(links[2]).toContain("/assets/wide-");
    for (const l of links) expect(l).toContain('type="image/avif"');
  });

  test("a picture named at run time takes art, and may be one", () => {
    registerImageRuntime({ widths: [128, 640], formats: ["webp"] });
    const html = render({
      src: "/photos/pier.jpg",
      alt: "",
      width: 1200,
      height: 800,
      sizes: "100vw",
      art: [
        { media: "(max-width: 40rem)", src: "/photos/pier-tall.jpg", width: 600, height: 900 },
        { media: "(max-width: 60rem)", src: square },
      ],
    });
    const sources = tags(html, "source");
    // webp and the fallback of the runtime entry, three of the imported one, then the default's webp
    expect(sources).toHaveLength(6);
    expect(sources[0]).toContain("/_image?src=%2Fphotos%2Fpier-tall.jpg&amp;w=128&amp;f=webp 128w");
    expect(sources[0]).toContain('type="image/webp"');
    expect(sources[1]).not.toContain("type=");
    expect(sources[1]).toContain('media="(max-width: 40rem)"');
    expect(sources[1]).toContain('height="900"');
    expect(sources[2]).toContain("/assets/square-");
  });

  test("what an entry may not be", () => {
    const bad = (art: unknown, message: RegExp) => expect(() => render({ src: wide, alt: "", art })).toThrow(message);
    bad("x", /art.*a list/);
    bad([{ src: tall }], /media/);
    bad([{ media: "", src: tall }], /media/);
    bad([{ media: "screen", src: tall }], /condition in parentheses/);
    bad([{ media: "(max-width: 40rem), print", src: tall }], /one condition/);
    bad([{ media: "(max-width: 40rem", src: tall }], /parentheses/);
    bad([{ media: '(max-width: 40rem)"><script>', src: tall }], /media/);
    bad([{ media: "(max-width: 40rem)", src: { src: "x" } }], /art\[0\]>\.src/);
    bad([{ media: "(max-width: 40rem)", src: "https://elsewhere.example/a.jpg" }], /art\[0\]/);
    bad([{ media: "(max-width: 40rem)", src: "/photos/a.jpg" }], /runtime|width and height/);
    bad(Array.from({ length: 9 }, () => ({ media: "(max-width: 40rem)", src: tall })), /at most 8/);
    bad([{ media: "(max-width: 40rem)", src: tall, extra: 1 }], /"extra"/);
  });

  test("a media condition is one the page can negate, and nothing that leaves the attribute", () => {
    expect(artMediaRefusal("(max-width: 40rem)")).toBeNull();
    expect(artMediaRefusal("(orientation: portrait) and (max-width: 40rem)")).toBeNull();
    expect(artMediaRefusal("(400px <= width <= 700px)")).toBeNull();
    for (const media of ["", " ", "print", "not (x)", "(a) , (b)", "(a))", "((a)", "(a);", "(a){", "(a)\n", "(" + "a".repeat(300) + ")", 7]) {
      expect(artMediaRefusal(media as string)).not.toBeNull();
    }
  });
});

describe("focus: the point of the picture the box keeps", () => {
  test("a name or a point becomes object-position, with object-fit: cover", () => {
    expect(focusPosition("center")).toBe("50% 50%");
    expect(focusPosition("top")).toBe("50% 0%");
    expect(focusPosition("bottom right")).toBe("100% 100%");
    expect(focusPosition("left")).toBe("0% 50%");
    expect(focusPosition({ x: 0.25, y: 0.8 })).toBe("25% 80%");
    const html = render({ src: wide, alt: "", width: 300, height: 300, focus: { x: 0.2, y: 0.5 } });
    expect(html).toContain("object-fit:cover");
    expect(html).toContain("object-position:20% 50%");
    expect(render({ src: wide, alt: "" })).not.toContain("object-position");
  });

  test("a style of the page's own wins over it", () => {
    const html = render({ src: wide, alt: "", focus: "top", style: { objectPosition: "10% 10%" } });
    expect(html).toContain("object-position:10% 10%");
    expect(html).not.toContain("50% 0%");
  });

  test("for a picture named at run time too", () => {
    registerImageRuntime({ widths: [128], formats: [] });
    const html = render({ src: "/photos/pier.jpg", alt: "", width: 100, height: 100, focus: "top left" });
    expect(html).toContain("object-position:0% 0%");
  });

  test("what is not a focus is refused where it is written", () => {
    for (const focus of ["middle", "top top", { x: 2, y: 0 }, { x: 0.5 }, { x: Number.NaN, y: 0 }, 3, "10% 10%; background:url(x)"]) {
      expect(() => render({ src: wide, alt: "", focus })).toThrow(/focus/);
    }
  });
});
