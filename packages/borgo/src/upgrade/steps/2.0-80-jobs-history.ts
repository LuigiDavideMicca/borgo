// The borgo_jobs table gains two columns and a table beside it in 2.0, and
// the statements run before the deploy. A migration is the app's to write and
// to run: this step says so when the app imports package jobs and nothing in
// its tree adds them - and says which are missing when a migration written
// for an earlier 2.0 adds history alone.
import type { Step } from "../../upgrade";

const step: Step = {
  id: "2.0/jobs-history",
  from: "1.0.0",
  to: "2.0.0",
  title: "The borgo_jobs table gains two columns and a table beside it",
  docs: "upgrading.md#data-to-migrate",
  async detect(app) {
    if (!app.hasGoFiles()) return [];
    const files = await app.goFacts([]);
    const uses = files?.flatMap((file) => file.imports.filter((i) => i.path.endsWith("/jobs")).map((i) => ({ file: file.file, line: i.line })))[0];
    if (!uses) return [];
    const sources = app.files((name) => /\.(sql|go)$/.test(name)).map((file) => app.read(file) ?? "");
    const whole = sources.some((text) => /jobs\.SchemaUpgrade/.test(text));
    const history = sources.some((text) => /add\s+column\s+(if\s+not\s+exists\s+)?history\b/i.test(text));
    const rest = sources.some((text) => /create\s+table\s+(if\s+not\s+exists\s+)?borgo_job_deps\b/i.test(text));
    const migrated = whole || (history && rest);
    let message = "this app uses package jobs: add a migration with the statements of jobs.SchemaUpgrade - `alter table borgo_jobs add column history text not null default '';` and the four that follow it in docs/upgrading.md - and run it BEFORE 2.0 is deployed - 2.0 refuses a table without them";
    if (migrated) message = "this app uses package jobs: run the migration with every statement of jobs.SchemaUpgrade (borgo_jobs.history and waiting, and the borgo_job_deps table: docs/upgrading.md) on every database BEFORE 2.0 is deployed there, once";
    else if (history) message = "this app uses package jobs, and its migration adds borgo_jobs.history alone: add a second migration with the four statements that follow that one in docs/upgrading.md - the waiting column, the borgo_jobs_waiting index, the borgo_job_deps table and its index - and not jobs.SchemaUpgrade whole, whose first statement fails on a table that has history; run it BEFORE 2.0 is deployed - 2.0 refuses a table without them";
    return [{ file: uses.file, line: uses.line, manual: true, confirm: migrated, message }];
  },
};

export default step;
