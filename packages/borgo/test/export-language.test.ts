import { expect, test } from "bun:test";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// docs/i18n.md: under localePrefix "never", borgo.Language(r) in "a handler a
// loader calls reads the language of the loader's page", and `borgo export
// --language it` writes "that language's" export. The fixture's /inbox prints
// the loader's lang and what /api/lang (borgo.Language) answered; under borgo
// start both say "it" for an Italian visitor (e2e/i18n-never.e2e.ts)
const REPO = join(import.meta.dir, "../../..");
const APP_HOST = join(REPO, "examples/tasks");
const CLI = join(import.meta.dir, "../src/cli.ts");

test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")))(
  "borgo export --language it: a handler the loader calls reads it, as under borgo start",
  () => {
    const dir = mkdtempSync(join(APP_HOST, "borgo-export-lang-"));
    try {
      cpSync(join(REPO, "e2e/fixtures/i18n-never"), dir, { recursive: true });
      copyFileSync(join(REPO, "go.sum"), join(dir, "go.sum"));
      rmSync(join(dir, "pages/news.tsx"));
      // its Matcher covers every page, which export rightly refuses to freeze
      rmSync(join(dir, "api/middleware.go"));
      const inbox = join(dir, "pages/inbox.tsx");
      writeFileSync(inbox, "export const prerender = true;\n" + readFileSync(inbox, "utf8"));
      const tidy = Bun.spawnSync(["go", "mod", "tidy"], { cwd: dir });
      expect(tidy.exitCode).toBe(0);
      const run = Bun.spawnSync([process.execPath, CLI, "export", "--language", "it"], {
        cwd: dir,
        env: { ...process.env, BORGO_RELOAD: "1", NO_COLOR: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
      if (run.exitCode !== 0) console.log(run.stdout.toString() + run.stderr.toString());
      expect(run.exitCode).toBe(0);
      const html = readFileSync(join(dir, "dist/site/inbox/index.html"), "utf8");
      expect(/<p id="lang">([^<]*)<\/p>/.exec(html)?.[1]).toBe("it");
      expect(/<p id="api">([^<]*)<\/p>/.exec(html)?.[1]).toBe("it");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  300_000,
);
