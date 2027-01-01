// borgo upgrade names the forms whose post will be refused for want of a CSRF
// field - and no form whose field is drawn by a component inside it: a line
// that is wrong is a line that is skipped, with the right one beside it.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { upgrade } from "../src/upgrade";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function named(files: Record<string, string>): Promise<string[]> {
  root = mkdtempSync(join(tmpdir(), "borgo-upgrade-csrf-"));
  for (const [file, text] of Object.entries({ "package.json": JSON.stringify({ dependencies: { "borgo-framework": "^1.7.0" } }), ...files })) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const step = (await upgrade(root, { to: "2.0.0" })).steps.find((one) => one.id === "2.0/csrf-dev");
  return (step?.findings ?? []).map((one) => `${one.file}:${one.line}`);
}
const page = (top: string, inside: string) => ({ "pages/index.tsx": `${top}\nexport default () => (\n  <form method="post">\n    ${inside}\n    <button>go</button>\n  </form>\n);\n` });
const formOf = (text: string) => [`pages/index.tsx:${text.slice(0, text.lastIndexOf("<form method")).split("\n").length}`];
const field = 'import { CsrfField } from "borgo-framework";\n';
const hidden = "function Hidden({ intent }: { intent: string }) {\n  return <><CsrfField /><input type=\"hidden\" name=\"intent\" value={intent} /></>;\n}\n";

for (const [name, files] of Object.entries({
  "a component of the same file": page(field + hidden, '<Hidden intent="save" />'),
  "one that is kept in a const": page(`${field}const Hidden = () => <CsrfField />;`, "<Hidden />"),
  "one in a wrapper, by its name": page(`import { memo } from "react";\n${field}const Plain = () => <CsrfField />;\nconst Hidden = memo(Plain);`, "<Hidden />"),
  "one that draws one that draws it": page(`${field}${hidden}const Fields = () => <div><Hidden intent="x" /></div>;`, "<p><Fields /></p>"),
  "one of a file it imports, by another name": { ...page('import { Hidden as Mine } from "../components/hidden";', "<Mine />"), "components/hidden.tsx": `${field}export ${hidden}` },
  "the default of a file, through tsconfig's paths": {
    ...page('import Hidden from "@/components/hidden";', "<Hidden />"),
    "components/hidden.tsx": `${field}${hidden}export default Hidden;\n`,
    "tsconfig.json": '{\n  // the app\'s own\n  "compilerOptions": { "paths": { "@/*": ["./*"] } },\n  "include": ["**/*", ".borgo/api-types.d.ts", ".borgo/page-routes.d.ts"]\n}\n',
  },
  "a default that is a function of no name, in a folder's index": { ...page('import Hidden from "./parts";', "<Hidden />"), "pages/parts/index.tsx": `${field}export default () => <CsrfField />;\n` },
  "through a barrel": { ...page('import { Hidden } from "../ui";', "<Hidden />"), "ui/index.ts": 'export * from "./other";\nexport { Secret as Hidden } from "./secret";\n', "ui/other.tsx": "export const Other = () => null;\n", "ui/secret.tsx": `${field}export const Secret = () => <CsrfField />;\n` },
}))
  test(`not named: the field is in ${name}`, async () => expect(await named(files)).toEqual([]));

for (const [name, files] of Object.entries({
  "a component with no field": page("const Hidden = () => <input type=\"hidden\" />;", "<Hidden />"),
  "a component of a package": page('import { Hidden } from "a-package";', "<Hidden />"),
  "a file that is not there": page('import { Hidden } from "../components/gone";', "<Hidden />"),
  "components that draw each other": page("const A = () => <B />;\nconst B = () => <A />;", "<A />"),
  "another component of the same file has it": page(`${field}${hidden}const Other = () => <i />;`, "<Other />"),
  "another export of the file it imports": { ...page('import { Other } from "../ui";', "<Other />"), "ui.tsx": `${field}export ${hidden}export const Other = () => <i />;\n` },
  "the field of another form": page(`${field}const Search = () => <form method="post"><CsrfField /></form>;`, "<Search />"),
  "one that is in a comment": page(field + hidden, '{/* <Hidden intent="save" /> */}'),
}))
  test(`named: ${name}`, async () => expect(await named(files)).toEqual(formOf(files["pages/index.tsx"])));
