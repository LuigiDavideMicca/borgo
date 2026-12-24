// A .gif of images/ is made into sizes and published since 2.0; 1.x left it
// alone. An app that builds has nothing to edit - but a GIF kept in the
// folder for something else is now a file of public/assets, and no file of
// the app says whether that is wanted. Each is named, and the question stays
// pending until --confirm.
import type { Finding, Step } from "../../upgrade";

const step: Step = {
  id: "2.0/images-gif",
  from: "1.0.0",
  to: "2.0.0",
  title: "A .gif of images/ is made into sizes and published",
  docs: "upgrading.md#tightened-defaults-and-conventions",
  detect(app) {
    const found: Finding[] = [];
    for (const file of app.files((f) => /^images\/.+\.gif$/i.test(f))) {
      found.push({
        file,
        line: 1,
        manual: true,
        confirm: true,
        message:
          `${file} was left alone by 1.x; since 2.0 the build makes it into sizes - an animated WebP, a GIF and a still when it moves - and publishes them in public/assets. ` +
          `Nothing to edit if that is wanted. A GIF that should not be published moves out of images/; one the app shows by its address belongs in public/. Then: borgo upgrade --confirm 2.0/images-gif`,
      });
    }
    return found;
  },
};

export default step;
