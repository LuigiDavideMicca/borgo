// A .ttf, .otf or .woff of fonts.ts is served as a woff2 since 2.0: another
// address and another type than 1.x served it under. The page is drawn as
// before and nothing has to move; what could notice is the app's own - a
// preload written by hand, a rule of a CDN or a proxy for .ttf, a hash - and
// no file of the app says whether there is one. Each such file is named, and
// the question stays pending until --confirm.
import { lineAt, type Finding, type Step } from "../../upgrade";

// a path of fonts.ts that is not a woff2, on a line that does not settle convert itself
const SERVED_AS_IT_WAS = /path\s*:\s*(["'])([^"'\n]+\.(?:ttf|otf|woff))\1/gi;

const step: Step = {
  id: "2.0/font-conversion",
  from: "1.0.0",
  to: "2.0.0",
  title: "A .ttf, .otf or .woff of fonts.ts is served as the woff2 the build makes of it",
  docs: "upgrading.md#assets-and-content",
  detect(app) {
    const text = app.read("fonts.ts");
    if (text === null) return [];
    const found: Finding[] = [];
    for (const match of text.matchAll(SERVED_AS_IT_WAS)) {
      const line = lineAt(text, match.index);
      if (/\bconvert\s*:/.test(text.split("\n")[line - 1] ?? "")) continue;
      found.push({
        file: "fonts.ts",
        line,
        manual: true,
        confirm: true,
        message:
          `${match[2]} is served as a woff2 since 2.0, a third of the size, under a new /assets/ address and as font/woff2. Nothing to edit for the page: ` +
          `the stylesheet and the preload the build writes name the new file. If something of yours names the old one - a <link rel="preload"> written by hand, ` +
          `a rule of a CDN or a proxy for its extension - add convert: false to this entry to serve the file as it is. Then: borgo upgrade --confirm 2.0/font-conversion`,
      });
    }
    return found;
  },
};

export default step;
