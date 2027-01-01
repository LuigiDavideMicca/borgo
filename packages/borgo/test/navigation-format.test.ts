import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decode, encode, kept, Refusal, type Drawn, type Tab } from "./navigation-format";

// docs/design/navigation-format.md, held by the cases internal/navigation/format_test.go reads too: one file, two
// readers that share no line of code. Where they differ, the document is not clear enough
type Wire = { text?: string; lines?: unknown[]; pieces?: [string, number][]; hex?: string };
type Case = {
  name: string;
  tab?: Tab;
  source?: Parameters<typeof encode>[0];
  wire?: Wire;
  absent?: string[];
  dom?: unknown;
  head?: unknown;
  refuse?: string;
  load?: string;
  go?: string;
  nodes?: number;
  then?: { wire: Wire; dom?: unknown; kept: string[]; made: string[]; gone: string[] };
};
const file = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/navigation-format.json"), "utf8")) as { tab: Tab; cases: Case[] };

const bytes = (w: Wire): Uint8Array =>
  Buffer.concat([
    Buffer.from((w.text ?? "") + (w.lines ?? []).map((line) => (typeof line === "string" ? line : JSON.stringify(line)) + "\n").join("") + (w.pieces ?? []).map(([s, n]) => s.repeat(n)).join("")),
    Buffer.from(w.hex ?? "", "hex"),
  ]);
const answer = (w: Uint8Array, tab: Tab) => {
  try {
    return decode(w, tab);
  } catch (error) {
    if (error instanceof Refusal) return { refuse: error.code };
    throw error;
  }
};
// objects are made without a prototype by the reader: compared as what they say
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

test("the file of cases is whole", () => expect(file.cases.length).toBeGreaterThanOrEqual(60));

for (const c of file.cases) {
  test(`navigation format: ${c.name}`, () => {
    const tab = c.tab ?? file.tab;
    let given = c.wire ? bytes(c.wire) : new Uint8Array();
    if (c.source) {
      const written = encode(c.source, tab.templates);
      for (const word of c.absent ?? []) expect(written).not.toContain(word);
      const lines = (text: string) => text.trimEnd().split("\n").map((line) => JSON.parse(line) as unknown);
      if (c.wire) expect(lines(written)).toEqual(lines(Buffer.from(given).toString()));
      given = Buffer.from(written);
    }
    const got = answer(given, tab);
    if (c.refuse) return expect(got).toEqual({ refuse: c.refuse });
    if (c.load) return expect(got).toEqual({ load: c.load });
    if (c.go) return expect(got).toEqual({ go: c.go });
    expect(got).toHaveProperty("dom");
    const page = got as Drawn;
    if (c.dom) expect(plain(page.dom)).toEqual(c.dom);
    if (c.head) expect(plain(page.head)).toEqual(c.head);
    if (c.nodes) expect(page.ids.length).toBe(c.nodes);
    if (!c.then) return;
    const next = answer(bytes(c.then.wire), tab) as Drawn;
    if (c.then.dom) expect(plain(next.dom)).toEqual(c.then.dom);
    const { kept: stay, made, gone } = kept(page, next);
    expect({ kept: stay, made, gone }).toEqual({ kept: c.then.kept, made: c.then.made, gone: c.then.gone });
  });
}
