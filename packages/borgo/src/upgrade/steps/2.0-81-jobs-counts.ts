// Queue.Counts told four states in 1.x, and "ready" was every job not yet run.
// 2.0 tells the ones that wait apart - scheduled, retrying, waiting - so a
// number read off "ready" gets smaller, an alert on it goes quiet, and nothing
// fails. Each line that reads it is named. Which of the two the line means, no
// file shows: a person closes it.
import { matchingLines, type Finding, type Step } from "../../upgrade";

const JOBS = /"github\.com\/LuigiDavideMicca\/borgo(?:\/v\d+)?\/jobs"/;
const CALL = /\.Counts\(/;
const READY = /(["'`])ready\1/;
// beside another state, "ready" is a job's
const OTHER = /(["'`])(?:running|dead)\1/;
// in Go 'ready' is SQL's, and the column says what it said
const words = (pattern: RegExp, file: string) => (file.endsWith(".go") ? new RegExp(pattern.source.replace("'", "")) : pattern);

// a line with its comment taken out: one that begins it, or stands after a blank
const code = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:\/\/|\*|\/\*).*$|\s\/\/.*$/, ""))
    .join("\n");

const THEN = "Then: borgo upgrade --confirm 2.0/jobs-counts";
const SPLIT = 'Counts says "ready" since 2.0 of a job a worker could take now, and no longer of one that waits: for its time ("scheduled"), for its next run after a failure ("retrying"), for other jobs ("waiting")';

const step: Step = {
  id: "2.0/jobs-counts",
  from: "1.0.0",
  to: "2.0.0",
  title: 'The counts of package jobs: what was "ready" is four states',
  docs: "upgrading.md#data-to-migrate",
  detect(app) {
    if (!app.hasGoFiles()) return [];
    const go = app.files((name) => name.endsWith(".go") && !name.endsWith(".gen.go")).map((file) => ({ file, text: app.read(file) ?? "" }));
    if (!go.some(({ text }) => JOBS.test(text))) return [];
    const calls = new Set(go.filter(({ text }) => CALL.test(code(text))).map(({ file }) => file));
    if (!calls.size) return [];
    const found: Finding[] = [];
    const name = (file: string, line: number, message: string) => found.push({ file, line, manual: true, confirm: true, message: `${message}. ${THEN}` });
    const browser = app.files((name) => /\.tsx?$/.test(name) && !name.endsWith(".d.ts")).map((file) => ({ file, text: app.read(file) ?? "" }));
    for (const { file, text } of [...go, ...browser]) {
      const plain = code(text);
      const lines = calls.has(file) || words(OTHER, file).test(plain) ? matchingLines(plain, words(READY, file)) : [];
      for (const { line } of lines) name(file, line, `${SPLIT}. Where this line means every job not yet run, add the four; where it means the backlog that is due, it is right as it is`);
      if (!lines.length && calls.has(file)) for (const { line } of matchingLines(plain, CALL)) name(file, line, `${SPLIT}. What reads this call's answer - a page, a dashboard, an alert - adds the four where it means every job not yet run`);
    }
    return found;
  },
};

export default step;
