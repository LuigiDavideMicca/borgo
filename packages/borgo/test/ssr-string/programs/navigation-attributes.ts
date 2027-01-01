// Program of navigation-writer.test.ts: one element at a time, every tag with every prop and every value of the lists
// below, as the renderer's HTML and as the node of an answer. What a parser makes of the first is what the second says.
import * as React from "react";
import { domOf, domOfAnswer } from "../../navigation-dom";
import { answerOf, read } from "../../navigation-writer";
import { renderToHtml, report } from "../engine";

const tags = ["div", "a", "img", "input", "button", "form", "textarea", "option", "select", "td", "label", "video", "iframe", "object", "area", "use", "svg", "x-el", "progress", "li"];
const props = ["title", "className", "class", "style", "href", "src", "xlinkHref", "action", "formAction", "data", "value", "defaultValue", "checked", "defaultChecked", "disabled", "hidden", "multiple", "aria-label", "data-x", "DATA-Y", "tabIndex", "htmlFor", "srcSet", "srcDoc", "download", "contentEditable", "rowSpan", "size", "onClick", "onclick", "ONLOAD", "nonce", "strokeWidth", "viewBox", "xmlLang", "is", "itemProp", "dir", "inert", "name", "type", "key2", "a b", "x><img", "x\"", "__proto__x", "suppressHydrationWarning", "autoFocus", "spellCheck", "colSpan", "width", "popover", "role", "id"];
const values: unknown[] = ["", "x", 0, 1, -1.5, NaN, true, false, null, undefined, "javascript:alert(1)", " \u0001java\nscript:alert(1)", "JAVASCRIPT:x", "\"><script>alert(1)</script>", "&quot;&amp;amp;'<", "a\r\nb\rc\0d", "\ud800", "https://x.test/?a=1&b=2", ["a", 1], { a: 1 }, { toString: () => "javascript:alert(2)" }, () => 1, Symbol("s"), 12n, "\u2028]]>", "__borgo_csrf", { color: "red", "--x": "\"</style>", width: 3 }];
const out: any = { wrong: [], same: 0, refused: 0, asked: 0 };
const html = (el: unknown) => {
  try {
    return renderToHtml(el, { onError: () => {} }) as string;
  } catch {
    return null;
  }
};
for (const tag of tags) for (const prop of props) for (const value of values) {
  const el = () => React.createElement(tag, { [prop]: value } as never);
  const written = html(el());
  const got = await answerOf(el());
  const said = `${tag} ${prop} ${typeof value === "object" ? JSON.stringify(value) : String(value)}`;
  try {
    const drawn = read(got.text);
    if ("load" in drawn) {
      out.asked++;
      // (an attribute no answer has, in a document that has it)
      if (written !== null && !/^on/i.test(prop) && !(tag === "x-el" && /javascript:|JAVASCRIPT:|java\n/.test(said))) out.wrong.push([said, "asks for the document", written]);
      continue;
    }
    if (!("dom" in drawn) || written === null) {
      out.wrong.push([said, "the document threw", got.text]);
      continue;
    }
    const a = domOf(written.toWellFormed(), tag === "td" ? "tr" : "div");
    // (never in an answer; the document has it for the policy of its own)
    for (const one of a) if (Array.isArray(one)) delete (one[1] as any).nonce;
    const b = await domOfAnswer(drawn);
    // (on an <svg> a parser writes small what is not one of the names SVG has, and setAttribute as it is given: what
    // React does in the browser too)
    for (const one of [...a, ...b]) if (Array.isArray(one) && one[0].startsWith("svg:")) one[1] = Object.fromEntries(Object.entries(one[1]).map(([k, v]) => [k.toLowerCase(), v]));
    if (JSON.stringify(a) !== JSON.stringify(b)) out.wrong.push([said, JSON.stringify(b), JSON.stringify(a)]);
    else out.same++;
  } catch (error) {
    out.wrong.push([said, "refused " + (error as Error).message, got.text.split("\n")[1]]);
  }
}
out.count = out.wrong.length;
out.wrong.length = Math.min(out.wrong.length, 40);
report(out);
