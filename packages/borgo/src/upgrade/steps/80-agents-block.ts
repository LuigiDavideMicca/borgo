// AGENTS.md: the part between borgo's two markers is the same in every app
// of one version, so an upgrade writes this version's. What is outside the
// markers is the team's and is not read. An app with no AGENTS.md gets none.
import { managedBlock, replaceManagedBlock, AGENTS_BEGIN } from "../../agents-block";
import { eolOf, lineAt, type Step } from "../../upgrade";

const inEol = (text: string, eol: string) => text.replace(/\r?\n/g, eol);

const step: Step = {
  id: "agents-block",
  from: "1.0.0",
  to: "*",
  title: "AGENTS.md: the block borgo manages",
  docs: "dev-experience.md#the-docs-on-disk",
  detect(app) {
    const file = app.read("AGENTS.md");
    if (file === null) return [];
    const eol = eolOf(file);
    const next = replaceManagedBlock(file, inEol(managedBlock(), eol));
    if (next === null) {
      if (!file.includes("borgo:agents:")) return [];
      return [{ file: "AGENTS.md", line: 1, manual: true, message: "the borgo markers are missing one of the pair, doubled or out of order: restore `<!-- borgo:agents:begin -->` and `<!-- borgo:agents:end -->`, once each, around the block" }];
    }
    if (next === file) return [];
    return [{ file: "AGENTS.md", line: lineAt(file, file.indexOf(AGENTS_BEGIN)), manual: false, message: "the managed block is another version's: rewrite it (what is outside the markers is not touched)" }];
  },
  apply(app) {
    const file = app.read("AGENTS.md");
    if (file === null) return;
    const next = replaceManagedBlock(file, inEol(managedBlock(), eolOf(file)));
    if (next !== null && next !== file) app.write("AGENTS.md", next);
  },
};

export default step;
