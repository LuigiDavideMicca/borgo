// The borgo_jobs table gains a column in 2.0, and the statement runs before
// the deploy. A migration is the app's to write and to run: this step says
// so when the app imports package jobs and nothing in its tree adds the column.
import type { Step } from "../../upgrade";

const step: Step = {
  id: "2.0/jobs-history",
  from: "1.0.0",
  to: "2.0.0",
  title: "The borgo_jobs table gains a column",
  docs: "upgrading.md#data-to-migrate",
  async detect(app) {
    if (!app.hasGoFiles()) return [];
    const files = await app.goFacts([]);
    const uses = files?.flatMap((file) => file.imports.filter((i) => i.path.endsWith("/jobs")).map((i) => ({ file: file.file, line: i.line })))[0];
    if (!uses) return [];
    const migrated = app
      .files((name) => /\.(sql|go)$/.test(name))
      .some((file) => /add\s+column\s+(if\s+not\s+exists\s+)?history\b|jobs\.SchemaUpgrade/i.test(app.read(file) ?? ""));
    return [
      {
        file: uses.file,
        line: uses.line,
        manual: true,
        confirm: migrated,
        message: migrated
          ? "this app uses package jobs: run the migration with every statement of jobs.SchemaUpgrade (borgo_jobs.history, waiting, awaited, and the borgo_job_deps table: docs/upgrading.md) on every database BEFORE 2.0 is deployed there"
          : "this app uses package jobs: add a migration with the statements of jobs.SchemaUpgrade - `alter table borgo_jobs add column history text not null default '';` and the five that follow it in docs/upgrading.md - and run it BEFORE 2.0 is deployed - 2.0 refuses a table without them",
      },
    ];
  },
};

export default step;
