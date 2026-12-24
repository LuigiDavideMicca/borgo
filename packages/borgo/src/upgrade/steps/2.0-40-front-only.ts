// `borgo start --front-only` is removed in 2.0: the command refuses it.
import { editScripts, flagElsewhere, flagInScripts, stripFlag, type Step } from "../../upgrade";

const step: Step = {
  id: "2.0/front-only",
  from: "1.0.0",
  to: "2.0.0",
  title: "borgo start --front-only is removed",
  docs: "upgrading.md#cli-and-tooling",
  detect(app) {
    return [
      ...flagInScripts(app, "--front-only", "removed in 2.0: `borgo start` runs both halves on one host"),
      ...flagElsewhere(app, "--front-only", "remove --front-only: `borgo start` refuses it since 2.0, and runs both halves on one host"),
    ];
  },
  apply: (app, findings) => editScripts(app, findings, stripFlag("--front-only")),
};

export default step;
