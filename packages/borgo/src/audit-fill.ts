// borgo audit, code/fill-unguarded: a middleware in Go that asks borgo.IsFill
// in order to let the call of a kept component past the check it makes of
// everybody else. The answer behind the check is then given to nobody, kept,
// and shown to all. Read as text, and not compiled: what refuses is known by
// its status (401, 403), a redirect, a return under a question about the
// session, or a function handed the answer whose name says it guards. A check
// inside another function, by any other name, is not seen.

export type FillGuard = { line: number; text: string };

// comments and what is quoted, blanked: every place keeps its own
const bare = (go: string) =>
  go.replace(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*"|`[^`]*`|'(?:\\.|[^'\\\n])+'/g, (part) => (part[0] === "/" ? part.replace(/[^\n]/g, " ") : part[0] + part.slice(1, -1).replace(/[^\n]/g, " ") + part[0]));

type Block = { head: string; begun: number; from: number; to: number; within: Block | null; inner: Block[] };
// the blocks of a file, each with what is written before its brace
function blocksOf(text: string): Block[] {
  const all: Block[] = [];
  let open = null as Block | null;
  // where the statement in hand began, and how deep in parentheses it is: a
  // func literal among the arguments of a call starts over
  let begun = 0;
  // the last thing written, blanks apart: a line that ends in one of these goes on
  let last = "";
  for (let i = 0; i < text.length; i++) {
    const at = text[i]!;
    if (at === "{") {
      const block: Block = { head: text.slice(Math.max(begun, i - 4_000), i).trim(), begun, from: i + 1, to: text.length, within: open, inner: [] };
      open?.inner.push(block);
      all.push(block);
      open = block;
      begun = i + 1;
    } else if (at === "}") {
      if (open) open.to = i;
      open = open?.within ?? null;
      begun = i + 1;
    } else if (at === "\n" && !",(&|".includes(last || "x")) begun = i + 1;
    if (at.trim()) last = at;
  }
  return all;
}
const isFunc = (block: Block) => /\bfunc\b[^{}]*$/.test(block.head);
// the text of a stretch, without the bodies of the functions written in it
const without = (text: string, from: number, to: number, blocks: Block[]) => {
  let out = text.slice(from, to);
  for (const one of blocks) if (one.from >= from && one.to <= to && isFunc(one)) out = out.slice(0, one.from - from) + " ".repeat(one.to - one.from) + out.slice(one.to - from);
  return out;
};

const REFUSES = /\b(?:StatusUnauthorized|StatusForbidden)\b|\(\s*w\s*,[^()]*\b40[13]\b|\bWriteHeader\(\s*40[13]\s*\)|\bhttp\.Redirect\s*\(|\b\w*(?:[Rr]equire|[Gg]uard|[Aa]uthori[sz]e|[Dd]eny|[Rr]eject|[Ff]orbid|[Mm]ustBe)\w*\s*\(\s*w\b/;
const PASSES = /\.ServeHTTP\s*\(|\bnext\w*\s*\(\s*w\b/;
const ABOUT_WHO = /session|sign|auth|user|login|logged|cookie|allowed|permi|!\s*ok\b/i;
const RETURNS = /(?:^|[\n;{])\s*return\s*(?=[\n;}]|$)/;

function refuses(text: string, from: number, to: number, blocks: Block[]): boolean {
  if (REFUSES.test(without(text, from, to, blocks))) return true;
  return blocks.some((one) => one.from >= from && one.to <= to && /^\s*(?:\}?\s*else\s+)?if\b/.test(one.head) && ABOUT_WHO.test(one.head) && RETURNS.test(text.slice(one.from, one.to)) && !PASSES.test(text.slice(one.from, one.to)));
}

/** Whether a file of Go asks what IsFill answers, in its code. */
export const asksFill = (go: string): boolean => go.includes("IsFill") && /\bIsFill\s*\(/.test(bare(go));

/** Where a file of Go lets the call of a kept component past a check. */
export function fillGuards(go: string): FillGuard[] {
  if (!go.includes("IsFill")) return [];
  // (the import's path is a string: read before those are blanked)
  const named = /(?:^|\n)\s*(?:import\s+)?(?:([\w.]+)[ \t]+)?"github\.com\/LuigiDavideMicca\/borgo(?:\/v\d+)?"/.exec(go);
  if (!named) return [];
  const pack = named[1] && named[1] !== "import" ? named[1] : "borgo";
  const call = pack === "." ? "\\bIsFill" : `\\b${pack}\\.IsFill`;
  const text = bare(go);
  const blocks = blocksOf(text);
  const out: FillGuard[] = [];
  // the call itself, or a name it was given, also with another reason to go on: ok || borgo.IsFill(r)
  const names = [...new Set([...text.matchAll(new RegExp(`\\b(\\w+)\\s*:?=(?!=)(?:[^\\n;{}]{0,200}?\\|\\|)?\\s*${call}\\s*\\(`, "g"))].map(([, name]) => name))].slice(0, 20);
  const asking = new RegExp(`(!\\s*\\(?\\s*|\\bfalse\\s*==\\s*|\\btrue\\s*!=\\s*)?(?:${[`${call}\\s*\\([^()]*\\)`, ...names.map((name) => `\\b${name}\\b(?!\\s*:?=(?!=))`)].join("|")})(\\s*(?:==\\s*false|!=\\s*true)\\b)?`);
  let looked = 0;
  for (const block of blocks) {
    const condition = /(?:^|\belse\s+)if\b([\s\S]*)$/.exec(block.head)?.[1];
    if (condition === undefined) continue;
    const asks = asking.exec(condition.slice(condition.lastIndexOf(";") + 1));
    if (!asks) continue;
    // (no app has so many; a file made to keep this busy may)
    if (++looked > 200) break;
    let func: Block | null = block.within;
    while (func && !isFunc(func)) func = func.within;
    if (!func) continue;
    const after = blocks.find((one) => one.from > block.to);
    const others = after && /^\s*else\s*$/.test(text.slice(block.to + 1, after.from - 1)) ? after : null;
    const not = !asks[1] !== !asks[2];
    const forOthers = not ? block : others;
    const forFills = not ? others : block;
    const passed = forFills ? text.slice(forFills.from, forFills.to) : "";
    const hit =
      // only the others are checked
      (forOthers !== null && refuses(text, forOthers.from, forOthers.to, blocks)) ||
      // the fill goes on to the handler, and what is below checks the others
      (PASSES.test(passed) && RETURNS.test(passed) && refuses(text, (others ?? block).to + 1, (block.within ?? func).to, blocks));
    if (hit) out.push({ line: text.slice(0, block.from).split("\n").length, text: go.slice(block.begun, block.from).replace(/\s+/g, " ").trim() });
  }
  return out;
}
