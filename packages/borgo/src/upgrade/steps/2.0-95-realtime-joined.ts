// "__joined" is the relay's own event since 2.0, as "__count" always was: it
// tells a subscription that resumes where its topic stands. 1.x relayed an
// event of that name like any other; 2.0 answers borgo.Push of one with an
// error and drops one a browser publishes. The name is the app's to choose,
// so each place it is written is named and nothing is edited.
import { matchingLines, type Finding, type Step } from "../../upgrade";

const step: Step = {
  id: "2.0/realtime-joined",
  from: "1.0.0",
  to: "2.0.0",
  title: 'The event name "__joined" is the relay\'s own',
  docs: "upgrading.md#realtime",
  detect(app) {
    const found: Finding[] = [];
    const named = /(["'`])__joined\1/;
    for (const file of app.files((name) => /\.(go|ts|tsx|mts|js|jsx|mjs)$/.test(name) && !name.endsWith(".d.ts") && !name.endsWith("_test.go"))) {
      const text = app.read(file) ?? "";
      if (!text.includes("__joined")) continue;
      for (const { line } of matchingLines(text, named)) {
        found.push({
          file,
          line,
          manual: true,
          message:
            'an event named "__joined" is the relay\'s own since 2.0 - its word to a subscription that resumes: borgo.Push of it returns an error, a browser\'s publish of it is dropped, and subscribe({ resume: true }) never hands it to the page. Give the app\'s event another name, here and where it is listened for',
        });
      }
    }
    return found;
  },
};

export default step;
