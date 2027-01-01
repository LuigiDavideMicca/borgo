// Since 2.0 `borgo start` can render pages with borgo's own renderer (opt-in,
// BORGO_SSR=borgo), and
// react-dom/server renders only what it hands back. No source needs a
// rewrite; what this step finds is what would behave differently, or stop
// meaning anything: BORGO_SSR=string (now spelled borgo), an install that leaves the parser's
// binary out, a render that writes to its module, a test that compares the
// chunks of a page's stream.
import { editScripts, eolOf, lineAt, matchingLines, scriptLine, type Finding, type Step } from "../../upgrade";

const IN_SCRIPT = /(^|\s)BORGO_SSR=string(\s|$)/g;
const ENV_LINE = /^\s*(export\s+)?BORGO_SSR\s*=\s*["']?string["']?\s*$/;
const ELSEWHERE = /(^|[\s"'`\[,:-])BORGO_SSR(=|:\s*|\s+)["']?string\b/;
const NO_OPTIONAL = /\b(bun|npm|pnpm|yarn)\b.*(--omit[= ]optional|--no-optional|--ignore-optional)\b/;
const TEST_FILE = /(^|\/)(e2e|tests?|__tests__)\/.*\.tsx?$|\.(test|spec|e2e)\.tsx?$/;

const step: Step = {
  id: "2.0/renderer",
  from: "1.0.0",
  to: "2.0.0",
  title: "Pages can be rendered by borgo's renderer",
  docs: "upgrading.md#the-renderer",
  detect(app) {
    const found: Finding[] = [];
    // BORGO_SSR=string was the opt-in of the previews: the opt-in is spelled BORGO_SSR=borgo, and a start refuses the old value
    const pkg = app.pkg();
    for (const [name, script] of Object.entries((pkg?.json.scripts ?? {}) as Record<string, unknown>)) {
      if (typeof script !== "string") continue;
      if (/(^|\s)BORGO_SSR=string(?=\s|$)/.test(script)) {
        found.push({ file: "package.json", line: scriptLine(pkg!.text, name), manual: false, message: `script "${name}": BORGO_SSR=string is spelled BORGO_SSR=borgo (borgo's renderer, opt-in)`, data: { script: name } });
      }
      if (NO_OPTIONAL.test(script)) {
        found.push({
          file: "package.json",
          line: scriptLine(pkg!.text, name),
          manual: true,
          message: `script "${name}" installs without optional dependencies: borgo-framework's parser (oxc-parser) has its binary there, and BORGO_SSR_STATIC=1 turns itself off without it; drop the flag where the app is installed to run`,
        });
      }
    }
    for (const file of app.files((name) => /^\.env[^/]*$/.test(name))) {
      for (const { line } of matchingLines(app.read(file) ?? "", ENV_LINE)) {
        found.push({ file, line, manual: false, message: "BORGO_SSR=string is spelled BORGO_SSR=borgo (borgo's renderer, opt-in)", data: { envLine: true } });
      }
    }
    for (const file of app.deployFiles()) {
      const text = app.read(file) ?? "";
      for (const { line } of matchingLines(text, ELSEWHERE)) {
        found.push({ file, line, manual: true, message: "BORGO_SSR=string is spelled BORGO_SSR=borgo since 2.0, and borgo start refuses the old value: write borgo for borgo's renderer, or remove the line for react-dom/server" });
      }
      for (const { line } of matchingLines(text, NO_OPTIONAL)) {
        found.push({
          file,
          line,
          manual: true,
          message: "this install leaves optional dependencies out: borgo-framework's parser (oxc-parser) has its binary there, and BORGO_SSR_STATIC=1 turns itself off without it; drop the flag, or install in the stage that runs the app",
        });
      }
    }
    // A page the renderer hands back to react-dom/server runs its components twice in that request. A binding of
    // the module that a page file writes is the one side effect a file shows by itself
    for (const file of app.files((name) => /^pages\/.*\.tsx$/.test(name))) {
      const text = app.read(file) ?? "";
      for (const decl of text.matchAll(/^let\s+([A-Za-z_$][\w$]*)\b/gm)) {
        const name = decl[1]!.replace(/\$/g, "\\$");
        const write = new RegExp(`^[ \\t]+(?:${name}\\s*(?:[-+*/%|&^]|\\*\\*|\\|\\||&&|\\?\\?)?=(?!=)|${name}\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*${name}\\b)`, "m").exec(text);
        if (!write) continue;
        found.push({
          file,
          line: lineAt(text, write.index + write[0].search(/\S/)),
          manual: true,
          confirm: true,
          message: `"${decl[1]}" belongs to the module and is written here: if this line runs while the page renders (not in a loader, an action, an effect or a handler) it can run twice in one request under BORGO_SSR=borgo, when borgo's renderer hands the page back to react-dom/server; move the write out of the render, or leave the renderer off`,
        });
      }
    }
    // the late chunks of a streamed page are cut at other places
    for (const file of app.files((name) => TEST_FILE.test(name))) {
      const text = app.read(file) ?? "";
      if (!/\.getReader\(\)/.test(text) || !/text\/html|<!--\$|<template|\$RC\b/.test(text)) continue;
      const at = text.search(/\.getReader\(\)/);
      found.push({
        file,
        line: lineAt(text, at),
        manual: true,
        confirm: true,
        message: "this test reads a page's stream chunk by chunk: under BORGO_SSR=borgo the late parts of a streamed page are cut at other places (the bytes of each part are the same); compare the whole document, or the DOM",
      });
    }
    return found;
  },
  apply(app, findings) {
    editScripts(app, findings, (script) => script.replace(IN_SCRIPT, "$1BORGO_SSR=borgo$2"));
    for (const file of new Set(findings.filter((f) => (f.data as { envLine?: boolean } | undefined)?.envLine).map((f) => f.file))) {
      const env = app.read(file);
      if (env === null) continue;
      app.write(file, env.split(/\r?\n/).map((line) => (ENV_LINE.test(line) ? line.replace(/string(["']?\s*)$/, "borgo$1") : line)).join(eolOf(env)));
    }
  },
};

export default step;
