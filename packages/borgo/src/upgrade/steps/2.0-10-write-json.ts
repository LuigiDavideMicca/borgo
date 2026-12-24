// borgo.WriteJSON is removed in 2.0: borgo.JSON is the same call. Found and
// renamed as syntax, on the name the file imports borgo under - what
// borgogen's refuseRemoved stops the build on.
import type { Step } from "../../upgrade";

const step: Step = {
  id: "2.0/write-json",
  from: "1.0.0",
  to: "2.0.0",
  title: "borgo.WriteJSON is removed",
  docs: "upgrading.md#tightened-defaults-and-conventions",
  async detect(app) {
    if (!app.hasGoFiles()) return [];
    const files = await app.goFacts(["WriteJSON"]);
    if (files === null) {
      return [{ file: "go.mod", line: 1, manual: true, message: "go is not on PATH, so the Go files were not read: rename every borgo.WriteJSON( to borgo.JSON( - the arguments do not change" }];
    }
    return files.flatMap((file) =>
      file.uses.map((use) => ({
        file: file.file,
        line: use.line,
        column: use.column,
        manual: false,
        message: `${file.alias}.WriteJSON becomes ${file.alias}.JSON - the same arguments`,
      })),
    );
  },
  async apply(app) {
    await app.goRename({ WriteJSON: "JSON" });
  },
};

export default step;
