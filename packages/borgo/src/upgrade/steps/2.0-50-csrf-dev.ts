// The CSRF check is on under `borgo dev` since 2.0. BORGO_CSRF=1, which
// turned it on in 1.x, is taken out; a form with no <CsrfField /> and a
// fetch to /api that changes something are named for a person - both were
// already refused in production.
import { editScripts, eolOf, lineAt, scriptLine, type Finding, type Step } from "../../upgrade";

const ASSIGNMENT = /(^|\s)BORGO_CSRF=1(?=\s|$)\s*/g;

const step: Step = {
  id: "2.0/csrf-dev",
  from: "1.0.0",
  to: "2.0.0",
  title: "The CSRF check is on under borgo dev",
  docs: "upgrading.md#tightened-defaults-and-conventions",
  detect(app) {
    const found: Finding[] = [];
    const pkg = app.pkg();
    for (const [name, script] of Object.entries((pkg?.json.scripts ?? {}) as Record<string, unknown>)) {
      if (typeof script !== "string" || !/(^|\s)BORGO_CSRF=1(?=\s|$)/.test(script)) continue;
      found.push({
        file: "package.json",
        line: scriptLine(pkg!.text, name),
        manual: false,
        message: `script "${name}": remove BORGO_CSRF=1 (the check is on without it)`,
        data: { script: name },
      });
    }
    for (const file of app.files((name) => /^\.env[^/]*$/.test(name))) {
      const text = app.read(file) ?? "";
      text.split(/\r?\n/).forEach((line, i) => {
        if (/^\s*(export\s+)?BORGO_CSRF\s*=\s*["']?1["']?\s*$/.test(line)) {
          found.push({ file, line: i + 1, manual: false, message: "remove BORGO_CSRF=1 (the check is on without it)", data: { envLine: true } });
        }
      });
    }
    for (const file of app.files((name) => /^(pages|islands|lib)\/.*\.tsx$/.test(name))) {
      const text = app.read(file) ?? "";
      for (const form of text.matchAll(/<form\b[\s\S]*?<\/form>/g)) {
        const open = /^<form\b(?:[^>"'{]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*>/.exec(form[0])?.[0] ?? form[0];
        if (!/method\s*=\s*\{?\s*["'`]post["'`]/i.test(open) || form[0].includes("<CsrfField")) continue;
        found.push({
          file,
          line: lineAt(text, form.index!),
          manual: true,
          message: 'this <form method="post"> has no <CsrfField />: put one inside it (import { CsrfField } from "borgo-framework"), or the post answers 403',
        });
      }
    }
    for (const file of app.files((name) => /^(pages|islands|lib|client)\/.*\.tsx?$/.test(name))) {
      const text = app.read(file) ?? "";
      for (const call of text.matchAll(/(?<![.\w])fetch\(\s*["'`]\/api[\s\S]{0,400}?\)/g)) {
        if (!/method\s*:\s*["'`](POST|PUT|PATCH|DELETE)["'`]/i.test(call[0])) continue;
        found.push({
          file,
          line: lineAt(text, call.index!),
          manual: true,
          message: "this fetch changes something on /api and carries no CSRF token: call apiFetch (from borgo-framework) in its place, same arguments",
        });
      }
    }
    return found;
  },
  apply(app, findings) {
    editScripts(app, findings, (script) => script.replace(ASSIGNMENT, "$1").trim());
    for (const file of new Set(findings.filter((f) => (f.data as { envLine?: boolean }).envLine).map((f) => f.file))) {
      const env = app.read(file);
      if (env === null) continue;
      const eol = eolOf(env);
      app.write(file, env.split(/\r?\n/).filter((line) => !/^\s*(export\s+)?BORGO_CSRF\s*=\s*["']?1["']?\s*$/.test(line)).join(eol));
    }
  },
};

export default step;
