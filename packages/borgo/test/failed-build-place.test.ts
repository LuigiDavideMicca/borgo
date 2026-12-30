import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAssets, formatBuildLog } from "../src/build";

// where a build that failed says the mistake is: the line of the file as it was written

const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const cwd = process.cwd();
let dir = "";
afterEach(() => {
  process.chdir(cwd);
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

describe.skipIf(!existsSync(join(APP_HOST, "node_modules/react")))("the place of what could not be resolved", () => {
  for (const [what, page, at] of [
    ["the first line of a page", 'import { nope } from "@/lib/nope";\nexport default () => <p>{nope}</p>;\n', ":1:22"],
    ["single quotes, further down", "\nimport { useState } from 'react';\nimport {\n  nope,\n} from '@/lib/nope';\nexport default () => <p>{useState(nope)[0]}</p>;\n", ":5:8"],
    ["an import() in a page", 'export default () => <button onClick={() => import("@/lib/nope")}>x</button>;\n', ":1:52"],
  ] as const) {
    test(what, async () => {
      dir = mkdtempSync(join(APP_HOST, "borgo-place-"));
      mkdirSync(join(dir, "pages"));
      writeFileSync(join(dir, "pages/index.tsx"), page);
      writeFileSync(join(dir, "tsconfig.json"), '{"compilerOptions":{"paths":{"@/*":["./*"]}}}');
      process.chdir(dir);
      const error = await buildAssets(false).then(() => null, (e: Error) => e);
      expect(error?.message).toContain(`pages/index.tsx${at} `);
    }, 60_000);
  }
});

test("a line of the transpiler's that names nothing in the file is not said", () => {
  dir = mkdtempSync(join(APP_HOST, "borgo-place-"));
  const file = join(dir, "x.tsx");
  writeFileSync(file, "one\ntwo\n");
  const log = (line: number, lineText: string) => Object.assign(new Error("odd"), { position: { file, line, column: 2, lineText } });
  expect(formatBuildLog(log(2, "two"))).toContain("x.tsx:2:2 ");
  expect(formatBuildLog(log(9, "of the bundler"))).toContain("x.tsx ");
});
