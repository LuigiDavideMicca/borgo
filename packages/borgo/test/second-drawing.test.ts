// The second drawing of borgo dev --intarsio (src/second-drawing.ts): what react-dom says of a page Intarsio drew
import { beforeAll, describe, expect, test } from "bun:test";
import { compareDrawings } from "../src/drawing-compare";
import { DEV_CALLER_HEADER } from "../src/dev-errors";
import { COMPARE_PATH, compareAnswer } from "../src/second-drawing";
import { program } from "./ssr-string/run";

describe("two documents of one page", () => {
  const same = (ours: string, react: string, hydrated = true) => expect(compareDrawings(ours, react, { hydrated })).toBeNull();
  const parts = (ours: string, react: string, hydrated = true) => compareDrawings(ours, react, { hydrated });

  test("where they part is said by the elements it is in, with both sides", () => {
    expect(parts("<main><ul><li>a</li><li>b</li></ul></main>", "<main><ul><li>a</li><li>c</li></ul></main>")).toEqual({ at: "main > ul > li (2)", ours: '"b"', react: '"c"' });
    expect(parts('<p class="a">x</p>', '<p class="b">x</p>')).toEqual({ at: "p", ours: '<p class="a">', react: '<p class="b">' });
    expect(parts("<p><b>x</b></p>", "<p></p>")).toEqual({ at: "p", ours: "<b>", react: "(nothing)" });
    expect(parts("a", "<p>a</p>")).toEqual({ at: "the page", ours: '"a"', react: "<p>" });
    expect(parts("<script>1</script><p>a</p>", "<script>2</script><p>a</p>")).toEqual({ at: "script", ours: '"1"', react: '"2"' });
  });
  test("what one answer alone has is no difference: a nonce, the numbers of an island, the stack of a boundary that failed", () => {
    same('<style nonce="a">x</style>', '<style nonce="b">x</style>');
    same('<div data-borgo-island="A" data-borgo-iid="1"></div>', '<div data-borgo-island="A" data-borgo-iid="2"></div>');
    expect(parts('<div data-borgo-island="A"></div>', '<div data-borgo-island="B"></div>')).not.toBeNull();
    same('<!--$!--><template data-msg="a"></template>f<!--/$-->', '<!--$!--><template data-msg="b" data-stck="c"></template>f<!--/$-->');
  });
  test("on a server page, an id an island of another framework made of React's is no difference, and one of the page's is", () => {
    const island = (id: string) => `<div data-borgo-island="V"><i id="${id}" class="x" aria-labelledby="${id}"></i></div>`;
    same(island("R2R2-0"), island("Ra-0"), false);
    expect(parts(island("R2R2-0"), island("Ra-0"))).not.toBeNull();
    expect(parts('<i id="a"></i>', '<i id="b"></i>', false)).not.toBeNull();
  });
  test("a page the browser hydrates is held to its comments and its ids, a server page is not", () => {
    for (const [one, other] of [["a<!-- -->b", "ab"], ['<i id="_R_1_"></i>', '<i id="_R_2_"></i>']] as const) {
      expect(parts(one, other)).not.toBeNull();
      same(one, other, false);
    }
    same("<!--~b1.aaaaaaaa--><p>x</p><!--~/b1.aaaaaaaa-->", "<!--~c1.bbbbbbbb--><p>x</p><!--~/c1.bbbbbbbb-->", false);
  });
  test("a part that came later is where its script puts it", () => {
    const late = (more: string) => `<main><!--$?--><template id="B:0"></template><i>wait</i><!--/$--></main>${more}`;
    same(late('<div hidden id="S:0"><p>in</p></div><script>$RC("B:0","S:0")</script>'), "<main><!--$--><p>in</p><!--/$--></main>");
    expect(parts(late('<div hidden id="S:0"><p>in</p></div><script>$RC("B:0","S:0")</script>'), "<main><!--$--><p>on</p><!--/$--></main>")).toMatchObject({ at: "main > p" });
    same(late('<script>$RX("B:0","","m")</script>'), '<main><!--$!--><template data-msg="m"></template><i>wait</i><!--/$--></main>');
  });
  test("markup of the app's that nobody can read to its end is not called a difference", () => {
    const raw = '<main><!--$?--><template id="B:0"></template>w<!--/$--></main><div hidden id="S:0"><b><div></b></div><script>$RC("B:0","S:0")</script>';
    same(raw, "<main><!--$--><b><div></b><!--/$--></main>");
    same('<main><!--$?--><template id="B:0"></template>w<!--/$--></main><div hidden id="S:0"></div><p>x</p></div><script>$RC("B:0","S:0")</script>', "<main><!--$--></div><p>x</p><!--/$--></main>");
  });
});

describe("GET /__borgo/dev/compare.json", () => {
  const found = { page: null as unknown };
  const ask = async (headers: Record<string, string>, init: RequestInit = {}, path = COMPARE_PATH) => {
    const url = new URL(`http://localhost:3000${path}?page=%2Fx`);
    const res = await compareAnswer(new Request(url, { ...init, headers: { host: "localhost:3000", [DEV_CALLER_HEADER]: "1", ...headers } }), url, { found: async () => found.page } as never, { behindFront: true, token: "t".repeat(32) });
    return res && res.status;
  };
  const token = { "X-Borgo-Dev": "t".repeat(32) };
  test("is for a page of the session, on this machine, and only read", async () => {
    expect(await ask(token)).toBe(204);
    expect(await ask({})).toBe(403);
    expect(await ask({ "X-Borgo-Dev": "u".repeat(32) })).toBe(403);
    for (const said of ["0", ""]) expect(await ask({ ...token, [DEV_CALLER_HEADER]: said })).toBe(403);
    expect(await ask({ ...token, host: "example.com" })).toBe(403);
    expect(await ask(token, { method: "POST" })).toBe(405);
    expect(await ask(token, {}, "/__borgo/dev/errors.json")).toBeNull();
  });
});

describe("a page of borgo dev", () => {
  let r: any;
  beforeAll(async () => void (r = await program("second", [], { NODE_ENV: "development" })), 120_000);

  test("nothing of the corpus is said to be different", () => {
    expect(r.corpus.wrong).toEqual([]);
    expect(r.corpus.late).toBeGreaterThan(5);
  });
  test("react-dom's warnings are said, each with the component it is about, after the page has left", () => {
    expect(r.warnings.atOnce).toBe(0);
    const said = r.warnings.printed.join("\n");
    for (const word of [/unique "key" prop/, /Invalid DOM property.*class/, /Invalid event handler property.*onclick/, /`value` prop to a form field without an `onChange`/, /both value and defaultValue/, /aria-lable/, /`NaN` is an invalid value/, /Unsupported style property/, /Functions are not valid as a React child/, /incorrect casing/]) expect(said).toMatch(word);
    expect(r.warnings.printed.filter((line: string) => line.includes("unique")).length).toBe(1);
    expect(said).toMatch(/unique "key"[^]*?Rows[^]*?error: {5}at (?:Rows|<anonymous>):\d+/);
    expect(said).toMatch(/`NaN` is an invalid value[^\n]*\nerror: {5}at Everything:\d+/);
    expect(r.warnings.differs).toEqual([]);
  });
  test("what a component prints is printed once", () => expect(r.words).toEqual(["log: mine", "error: mine too"]));
  test("what a component asks for leaves the process once, reads and writes alike, and both drawings have the same answers", () => {
    expect(r.calls.calls).toEqual(["GET /a", "GET /a", "POST /write", "GET /down"]);
    expect(r.calls.html).toMatch(/answer \d+/);
    expect(r.calls.differs).toEqual([]);
  });
  test("a call the page had not made is not made, and ends the second drawing", () => expect(r.unknown).toEqual({ calls: ["GET /other/0"], differs: [], printed: [] }));
  test("a component that is not pure is no difference, and nothing is said of it", () => expect(r.impure).toEqual({ counter: [], parity: [], first: [], random: [], coin: [], now: [] }));
  test("another visitor's answer is not given, nor what was found of another site's page", () => {
    expect(r.mine[0]).not.toContain("answer");
    expect(r.hosts).toEqual([null, 1]);
  });
  test("cache() answers once in either drawing", () => expect(r.cached).toEqual({ html: "<p>true</p>", reacts: ["<p>true</p>"], differs: [] }));
  test("a warning is said once: not for the next request, nor by the drawings that make sure of a difference", () => {
    expect([r.again, r.rounds]).toEqual([1, 1]);
  });
  test("what react-dom alone does not draw twice alike is no difference", () => expect(r.reactAlone).toEqual([]));
  test("a page react-dom drew, whole or in a part that came later, is not drawn by it again", () => expect([r.byReact, r.refusedLater]).toEqual([0, 0]));
  test("it waits until no page is asked for", () => expect(r.quiet).toEqual({ during: 0, after: 12 }));
  test("a permission is asked once for both drawings, and one the page had not asked ends the second", () => expect(r.permissions).toEqual({ questions: ["read 1", "another's: 200", "read 2", "another's: 200"], drawn: 1 }));
  test("nothing leaves a drawing that was given up; while a request is answered, what is asked may be its own: a read is sent, a write is refused aloud", () => {
    const refused = expect.stringMatching(/^POST \/new was not sent: .*BORGO_DEV_COMPARE=0/);
    expect(r.shares).toEqual({ said: ["nothing", "nothing", "sent", refused, "nothing", "nothing"], calls: ["GET /new"], printed: [] });
  });
  test("what it had taken in hand is given back", () => expect(r.closed).toEqual([true, true]));
  test("what is shown of a page holds no control character", () => {
    expect(r.shown.printed.join("")).toContain('+ Intarsio   <i title="?[2Ja">');
    expect(r.shown.diff).toEqual(["  in i", '+ <i title="?[2Ja">', '- <i title="?[2Jb">']);
  });
  test("a difference is said once, with its place", () => {
    const one = { at: "main > ul > li (2)", ours: '"two"', react: '"tow"' };
    expect(r.difference).toEqual({ differs: [one], found: one });
  });
  test("a second drawing that throws, or never ends, is heard by nobody", () => {
    expect(r.threw).toEqual({ printed: [], differs: [] });
    expect(r.hung.differs).toEqual([]);
    expect(r.hung.over).toBeLessThan(2_000);
  });
  test("the page does not wait for it", () => {
    expect(r.slow.sent).toBeLessThan(110);
    expect(r.slow.over).toBeGreaterThan(r.slow.sent + 50);
  });
});
