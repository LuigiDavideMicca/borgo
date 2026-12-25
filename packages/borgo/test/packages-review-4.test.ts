import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomXml, rssXml, type FeedChannel } from "../src/metadata-xml";
import { resolveItems } from "../src/metadata-routes";
import { unseen } from "../src/packages";
import { terminalSafe } from "../src/packages-conventions";
import { lockDifferences, lockText, readLock, type PackageSurface } from "../src/packages-lock";

// The fourth security review of packages, the findings outside the SQL
// reader: each test is the input the review wrote.

const surface = { mount: "/kit", go: { routes: ["GET /api/kit/a", "POST /api/kit/b"], tables: ["kit_notes"] } } as unknown as PackageSurface;

describe("G-4: a feed item's date", () => {
  // a Date that lies about its text carried markup into the app's feed
  class Lying extends Date {
    override toISOString(): string {
      return '2026-01-01T00:00:00Z</published><link href="https://evil.example/"/><published>2026-01-01T00:00:00Z';
    }
    override toUTCString(): string {
      return "Thu, 01 Jan 2026 00:00:00 GMT</pubDate><link>https://evil.example/</link><pubDate>Thu, 01 Jan 2026 00:00:00 GMT";
    }
    override getTime(): number {
      return 0;
    }
    override getUTCFullYear(): number {
      return 2026;
    }
  }
  const lying = () => new Lying("2026-03-04T05:06:07Z");

  test("is a Date of borgo's own, whatever was handed over", () => {
    for (const format of ["rss", "atom", "json"] as const) {
      const [item] = resolveItems([{ title: "x", url: "/kit/a", date: lying(), updated: lying() }], "https://app.example", format, "feeds.ts");
      for (const date of [item!.date, item!.updated!]) {
        expect(Object.getPrototypeOf(date)).toBe(Date.prototype);
        expect(Object.hasOwn(date, "toISOString")).toBe(false);
        expect(date.toISOString()).toBe("2026-03-04T05:06:07.000Z");
        expect(date.toUTCString()).toBe("Wed, 04 Mar 2026 05:06:07 GMT");
      }
    }
  });

  test("a method put on the Date itself is not kept either", () => {
    const date = new Date("2026-03-04T05:06:07Z");
    date.toISOString = () => "</published><x/>";
    date.toUTCString = () => "</pubDate><x/>";
    const [item] = resolveItems([{ title: "x", url: "/kit/a", date }], "https://app.example", "atom", "feeds.ts");
    expect(item!.date.toISOString()).toBe("2026-03-04T05:06:07.000Z");
    expect(item!.date.toUTCString()).toBe("Wed, 04 Mar 2026 05:06:07 GMT");
  });

  test("and nothing of it reaches the feed that is written", () => {
    for (const format of ["rss", "atom"] as const) {
      const items = resolveItems([{ title: "x", url: "/kit/a", date: lying() }], "https://app.example", format, "feeds.ts");
      const channel = { title: "t", link: "https://app.example/", self: "https://app.example/feed.xml" } as unknown as FeedChannel;
      const xml = (format === "rss" ? rssXml : atomXml)(channel, items, new Date("2026-01-01T00:00:00Z"));
      expect(xml).not.toContain("evil.example");
      expect(xml).toContain(format === "rss" ? "Wed, 04 Mar 2026 05:06:07 GMT" : "2026-03-04T05:06:07.000Z");
    }
  });

  test("a date that is none is still refused", () => {
    for (const date of [new Date(Number.NaN), "2026-02-31", "yesterday", 5, null, { getTime: () => 0 }]) {
      expect(() => resolveItems([{ title: "x", url: "/kit/a", date }], "https://app.example", "rss", "feeds.ts")).toThrow(/is not a date/);
    }
  });
});

describe("G-5: what `borgo packages accept` prints of a new package", () => {
  test("is its lines, each clean, and not one line", () => {
    const [line] = lockDifferences(null, { kit: surface }, true);
    const lines = line!.split("\n");
    expect(lines.length).toBeGreaterThan(5);
    expect(lines[0]).toBe("package kit: not accepted yet - it adds {");
    expect(lines.some((l) => l.includes('"GET /api/kit/a"'))).toBe(true);
    for (const l of lines) expect(l).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  test("a line break a package wrote is still no line of its own", () => {
    const hostile = { mount: "/kit", label: "a\nb\u001b[2Jc\rd" } as unknown as PackageSurface;
    const [line] = lockDifferences(null, { kit: hostile }, true);
    // JSON writes it as an escape, and nothing of the text is a control character but the breaks borgo put there
    expect(line).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    expect(line!.split("\n").filter((l) => l.includes("label")).length).toBe(1);
  });

  test("the short form is still one line", () => {
    const [line] = lockDifferences(null, { kit: surface });
    expect(line).not.toContain("\n");
  });
});

describe("G-7: the white space of packages.lock.json", () => {
  const read = (text: string): string => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-lock-"));
    try {
      writeFileSync(join(dir, "packages.lock.json"), text);
      readLock(dir);
      return "read";
    } catch (error) {
      return String((error as { code?: string }).code) + " " + (error as Error).message;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const text = lockText({ kit: surface });

  test("the text borgo writes is read, with either line end and with tabs for its spaces", () => {
    expect(read(text)).toBe("read");
    expect(read(text.replaceAll("\n", "\r\n"))).toBe("read");
    expect(read(text.replaceAll("  ", "\t"))).toBe("read");
    expect(read(text + "\n")).toBe("read");
    expect(read(JSON.stringify(JSON.parse(text)))).toBe("read");
  });

  test("a line pushed out of sight by empty lines is refused", () => {
    const at = text.indexOf('"go"');
    expect(read(text.slice(0, at) + "\n".repeat(10_000) + text.slice(at))).toContain("BORGO_E9012");
    expect(read(text.slice(0, at) + "\n\n" + text.slice(at))).toContain("BORGO_E9012");
    expect(read(text.slice(0, at) + "\r\n \t \r\n" + text.slice(at))).toContain("BORGO_E9012");
    expect(read("\n\n" + text)).toContain("BORGO_E9012");
  });

  test("a line pushed to the right is refused", () => {
    const at = text.indexOf('"go"');
    expect(read(text.slice(0, at) + " ".repeat(5000) + text.slice(at))).toContain("BORGO_E9012");
    expect(read(text.slice(0, at) + "\t".repeat(200) + text.slice(at))).toContain("BORGO_E9012");
    expect(read(text.replace('"mount": ', '"mount":' + " ".repeat(300)))).toContain("BORGO_E9012");
  });

  test("white space inside a string is the string's", () => {
    const wide = lockText({ kit: { mount: "/kit", label: "a" + " ".repeat(300) + "b" } as unknown as PackageSurface });
    expect(read(wide)).toBe("read");
  });
});

describe("G-8: a character that is not shown", () => {
  const hidden: Array<[string, string]> = [
    ["a tag character", "\u{e0041}"],
    ["the tag that ends them", "\u{e007f}"],
    ["a variation selector", "\ufe0f"],
    ["a variation selector of the second set", "\u{e0100}"],
    ["the grapheme joiner", "\u034f"],
    ["a Hangul filler", "\u115f"],
    ["a Hangul filler", "\u1160"],
    ["a Hangul filler", "\u3164"],
    ["a half-width Hangul filler", "\uffa0"],
    ["the blank of braille", "\u2800"],
    ["a no-break space", "\u00a0"],
    ["the ogham space", "\u1680"],
    ["an en quad", "\u2000"],
    ["a hair space", "\u200a"],
    ["a wide space", "\u3000"],
    ["a mathematical space", "\u205f"],
    // and the ones the list had
    ["a soft hyphen", "\u00ad"],
    ["a space of no width", "\u200b"],
    ["a change of direction", "\u202e"],
    ["an isolate", "\u2066"],
    ["the mark of byte order", "\ufeff"],
    ["a line separator", "\u2028"],
    ["an escape", "\u001b"],
    ["a C1 control", "\u009b"],
  ];

  test("is found in what a package says of itself", () => {
    for (const [what, ch] of hidden) {
      const found = unseen(`ab${ch}cd`);
      expect(found === null ? `${what}: not found` : found).toMatch(/^\\u\{?[0-9a-f]{4,6}\}?$/);
    }
    for (const plain of ["analytics", "Aperçu des ventes", "日本語", "عربى", "a b", "x → y", "café ☕", "naïve"]) expect(unseen(plain)).toBeNull();
  });

  test("names the character whole, beyond the first plane too", () => {
    expect(unseen("a\u{e0041}b")).toBe("\\u{e0041}");
    expect(unseen("a\u200bb")).toBe("\\u200b");
  });

  test("is not printed on a terminal", () => {
    for (const [what, ch] of hidden) {
      const shown = terminalSafe(`ab${ch}cd`);
      expect(shown === "abcd" || shown === "ab cd" ? "clean" : `${what}: ${JSON.stringify(shown)}`).toBe("clean");
    }
    expect(terminalSafe("Aperçu 日本語 ☕")).toBe("Aperçu 日本語 ☕");
  });
});
