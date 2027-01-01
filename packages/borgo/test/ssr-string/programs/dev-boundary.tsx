// Program of engine-dev.test.ts: a boundary that fails, in the shell and after it, against React's development build
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { createStringSsr } from "../../../src/ssr-string/index";
import { collect, renderToHtml, report } from "../engine";

const Fails = (): never => { throw new Error('no <b> & "q"'); };
const Memo = React.memo(function InMemo() { return <Fails />; });
const Ref = React.forwardRef(function InRef(_: object, _ref) { return <Memo />; });
const Ctx = React.createContext(1);
const Late = async () => (await Bun.sleep(5), (<section><Fails /></section>));
let kept: Promise<void>;
const Uses = () => (React.use(kept), (<Fails />));
const Says = () => { throw "a string"; };
const Nothing = (): never => { throw Object.assign(new Error(""), { stack: undefined }); };
const trees: Record<string, () => React.ReactElement> = {
  shell: () => <div><Ctx value={2}><p><React.Suspense fallback="f"><ul><Ref /></ul></React.Suspense></p></Ctx></div>,
  late: () => <div><React.Suspense fallback="l"><Late /></React.Suspense></div>,
  uses: () => <div><React.Suspense fallback="u"><Uses /></React.Suspense></div>,
  text: () => <div><React.Suspense fallback="s"><Says /></React.Suspense></div>,
  empty: () => <div><React.Suspense fallback="s"><Nothing /></React.Suspense></div>,
  // the fallback fails too, inside another boundary
  nested: () => <div><React.Suspense fallback="o"><React.Suspense fallback={<Fails />}><Says /></React.Suspense></React.Suspense></div>,
};
// (React says where Uses is by calling it again, and the renderer does not)
// the error's own stack goes through whoever called the component, and is the one thing that is not alike
const still = (html: string) =>
  html
    .replace(/at Uses \([^)]*\)/g, "at Uses (\\u003canonymous>)")
    .replace(/ data-stck="([^"]*)"/g, (_, stack) => ` data-stck="${stack.split("\n").filter((line: string) => !/react-dom|ssr-string/.test(line) || line.includes("dev-boundary")).join("|")}"`)
    .replace(/,"(Switched[^"\\]*(?:\\.[^"\\]*)*)"/g, (_, stack) => `,"${stack.split(/\\n(?= {4}at |\\n|Error|no )/).filter((line: string) => !/react-dom|ssr-string/.test(line) || line.includes("dev-boundary")).join("|")}"`);
const pages: Record<string, [string, string]> = {};
for (const [name, tree] of Object.entries(trees)) {
  kept = Bun.sleep(5);
  const init = { onError: () => undefined };
  const theirs = await new Response(await renderToReadableStream(tree(), init)).text();
  kept = Bun.sleep(5);
  const ours = (await collect(renderToHtml(tree(), init))).html;
  pages[name] = [still(theirs), still(ours)];
}
const lines: string[] = [];
const ssr = createStringSsr(React, ReactDOM, renderToReadableStream as never, { log: (line) => lines.push(line), waits: () => true });
// the first page of the process is the renderer's, where it waits
await new Response(await ssr(<main>x</main>, { onError: () => {} }, "a.tsx")).text();
report({ development: typeof (React as any).captureOwnerStack === "function", off: (await ssr.state()).off, lines, pages });
