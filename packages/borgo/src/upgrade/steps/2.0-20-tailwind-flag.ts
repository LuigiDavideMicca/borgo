// --tailwind does nothing since 2.0: the stylesheet's first import decides.
// The flag goes out of the scripts of package.json; anywhere else it is
// named for a person.
import { editScripts, flagElsewhere, flagInScripts, stripFlag, type Step } from "../../upgrade";

const step: Step = {
  id: "2.0/tailwind-flag",
  from: "1.0.0",
  to: "2.0.0",
  title: "--tailwind does nothing",
  docs: "upgrading.md#tightened-defaults-and-conventions",
  detect(app) {
    return [
      ...flagInScripts(app, "--tailwind", "the stylesheet's first import decides since 2.0"),
      // `bun create borgo --tailwind` is the scaffolder's own flag, and stays
      ...flagElsewhere(app, "--tailwind", "remove --tailwind from this borgo command: it does nothing since 2.0", /create[- ]borgo/),
    ];
  },
  apply: (app, findings) => editScripts(app, findings, stripFlag("--tailwind")),
};

export default step;
