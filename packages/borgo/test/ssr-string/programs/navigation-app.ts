// Program of navigation-app.test.ts: writes a small app of server pages in the folder it is given, builds it there and
// says what the build left. Arguments: the folder, the line end of its sources, words to put in place of others.
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { GEN, report } from "../engine";

const [name, end = "lf", from = "", to = ""] = process.argv.slice(2);
const app = join(GEN, name!);
// borgo-framework as an install leaves it: a link, taken away by itself and before the folder - what it leads to is
// this package
const link = join(app, "node_modules/borgo-framework");
const clean = () => {
  if (lstatSync(link, { throwIfNoEntry: false })) (process.platform === "win32" ? rmdirSync : unlinkSync)(link);
  rmSync(app, { recursive: true, force: true });
};
clean();
const files: Record<string, string> = {
  "package.json": "{}",
  // left by a build with the switch: one without takes it away
  ".borgo/navigation.json": "{}",
  "index.html": "<!DOCTYPE html><html><head><title>n</title></head><body><!--app--></body></html>",
  "components/aB/Box.tsx": '"use client";\nimport { useState } from "react";\nexport function Box({ n }: { n: number }) {\n  const [a, set] = useState(n);\n  return (\n    <button title={`x\ny`} onClick={() => set(a + 1)}>\n      box {a}\n    </button>\n  );\n}\n',
  "components/a/other.tsx": '"use client";\nimport { useState } from "react";\nexport const Other = () => {\n  const [a, set] = useState(1);\n  return <i onClick={() => set(a + 1)}>other {a}</i>;\n};\n',
  "components/Admin.tsx": 'export const Admin = ({ ok }: { ok?: boolean }) => (ok ? <p className="n">FOR SOME</p> : null);\n',
  "pages/_layout.tsx": 'import type { ReactNode } from "react";\nexport default function Layout({ children }: { children: ReactNode }) {\n  return (\n    <div className="app">\n      <header>THE LAYOUT</header>\n      {children}\n    </div>\n  );\n}\n',
  "pages/index.tsx": 'import { Box } from "../components/aB/Box";\nimport { Other } from "../components/a/other";\nimport { Admin } from "../components/Admin";\nexport const hydrate = false;\nexport const loader = () => ({ v: "loader-1" });\nexport default function Page({ ok }: { ok?: boolean }) {\n  return (\n    <main title="x\ny">\n      <h1>EVERYBODY</h1>\n      <Box n={1} />\n      <Other />\n      <Admin ok={ok} />\n    </main>\n  );\n}\n',
  "pages/guarded.tsx": 'export const hydrate = false;\nexport default () => <main className="g">BEHIND A GUARD</main>;\n',
};
for (const [file, text] of Object.entries(files)) {
  mkdirSync(dirname(join(app, file)), { recursive: true });
  const said = from ? text.replaceAll(from, to) : text;
  writeFileSync(join(app, file), end === "crlf" ? said.replaceAll("\n", "\r\n") : said);
}
mkdirSync(dirname(link), { recursive: true });
symlinkSync(resolve(import.meta.dir, "../../.."), link, "junction");
process.chdir(app);
const { buildAssets } = await import("../../../src/build");
await buildAssets(false);
const left: Record<string, string> = {};
const walk = (dir: string) => {
  for (const one of readdirSync(dir)) {
    const path = `${dir}/${one}`;
    if (statSync(path).isDirectory()) walk(path);
    else if (!/\.(gz|br)$/.test(one)) left[path] = readFileSync(path, "utf8").replace(/"build":"[0-9a-f-]{36}"/, "");
  }
};
for (const dir of ["public", ".borgo"]) walk(dir);
process.chdir(GEN);
clean();
report(left);
