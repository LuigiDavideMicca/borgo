// Code on a page of this site is coloured on the server, by the same
// highlighter the docs are built with. Imported from loaders only, so that
// none of it reaches a browser.
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import go from "highlight.js/lib/languages/go";
import typescript from "highlight.js/lib/languages/typescript";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("go", go);
hljs.registerLanguage("tsx", typescript);

export const hl = (code: string, lang: "bash" | "go" | "tsx") => hljs.highlight(code.trim(), { language: lang }).value;
