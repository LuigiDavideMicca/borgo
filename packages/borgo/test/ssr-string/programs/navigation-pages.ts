// Program of navigation-writer.test.ts: the server pages of examples/tasks as answers. Each is the document's DOM; and
// with a word of its own in every field of the data, an answer holds none that the document does not.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { domOf, domOfAnswer, sameIds } from "../../navigation-dom";
import { answerOf, read } from "../../navigation-writer";
import { collect, renderToHtml, report } from "../engine";
import { appPages, type Shown } from "../navigation-pages";

const root = fileURLToPath(new URL("../../../../../examples/tasks", import.meta.url));
process.chdir(root);
const app = await appPages(root);
const i18n = { lang: "en", version: "v", messages: JSON.parse(readFileSync("messages/en.json", "utf8")), alternates: { en: "/en/x", it: "/it/x" } };
const pages: Shown[] = [
  { file: "about.tsx", path: "/about", props: {} },
  { file: "framed/index.tsx", path: "/framed", props: {} },
  { file: "islands.tsx", path: "/islands", props: {} },
  { file: "[lang]/about.tsx", path: "/en/about", props: {}, i18n },
  { file: "[lang]/blog/index.tsx", path: "/en/blog", props: { search: "/assets/s.json", posts: [{ url: "/en/blog/a", title: "A <b>", date: "2026-12-01", excerpt: "first", minutes: 3 }, { url: "/en/blog/b", title: "B", date: "2026-12-02", excerpt: "second", minutes: 4 }] }, i18n },
  { file: "[lang]/blog/[slug].tsx", path: "/en/blog/a", props: { title: "A", excerpt: "in the head and nowhere else", date: "2026-12-01", tags: ["x", "y"], html: "<h2 id=\"h\">H</h2><p>text &amp; <em>more</em></p>", toc: [{ id: "h", text: "H", depth: 2 }], minutes: 2, alternates: { en: "/en/blog/a", it: "/it/blog/a" }, lang: "en" }, i18n },
  { file: "_404.tsx", path: "/nowhere", props: {} },
  { file: "_500.tsx", path: "/broken", props: {} },
];
// every word and number of the data called by a name of its own, and in every object a field nobody knows of
const marked = (props: unknown, marks: string[]): any => {
  const mark = () => (marks.push(`m${marks.length}k`), marks.at(-1)!);
  if (typeof props === "string") return mark();
  if (typeof props === "number") return marks.push(String(700001 + marks.length)), Number(marks.at(-1));
  if (Array.isArray(props)) return props.map((p) => marked(p, marks));
  if (props === null || typeof props !== "object") return props;
  return { ...Object.fromEntries(Object.entries(props).map(([key, v]) => [key, marked(v, marks)])), password_hash: mark() };
};
const document = async (page: Shown) => (await collect(renderToHtml(await app.element(page), { onError: () => "d" }))).html;
const answer = async (page: Shown) => answerOf(await app.element(page), {}, { own: app.own });
const out: any = { wrong: [], pages: 0, templates: 0, lists: 0, raw: 0, marks: 0, drawn: 0, unseen: 0 };
for (const page of pages) {
  const got = await answer(page);
  const drawn = read(got.text);
  if (!("dom" in drawn)) {
    out.wrong.push([page.file, JSON.stringify(drawn), String((got.errors[0] as Error)?.stack)]);
    continue;
  }
  out.pages++;
  out.templates += got.text.split('["t","').length - 1;
  out.lists += got.text.split('["l","').length - 1;
  out.raw += got.text.split('["r","').length - 1;
  const [a, b] = [sameIds(await domOfAnswer(drawn)), sameIds(domOf(await document(page)))];
  if (a !== b) out.wrong.push([page.file, a.slice(0, 900), b.slice(0, 900)]);
  const marks: string[] = [];
  const with_ = { ...page, props: marked(page.props, marks), layouts: [marked({ user: { name: "n", email: "e" } }, marks), marked({ org: "o" }, marks)] };
  const [html, { text }] = [await document(with_), await answer(with_)];
  if (!("dom" in read(text))) out.wrong.push([page.file, "with marks", text.slice(-200)]);
  for (const mark of marks) {
    out.marks++;
    const has = new RegExp(`(?<!\\w)${mark}(?!\\w)`);
    if (has.test(html) !== has.test(text)) out.wrong.push([page.file, mark, has.test(html) ? "drawn and not sent" : "sent and not drawn"]);
    if (has.test(text)) out.drawn++;
    else out.unseen++;
  }
}
report(out);
