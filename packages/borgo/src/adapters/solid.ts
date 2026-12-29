// Solid: islands/Chart.solid.tsx. The extension says whose jsx a file is
// written in: a .tsx of islands/ is React's
import { defineAdapter, type IslandAdapter } from "./index";

const client = `import { createComponent, createSignal, mergeProps, sharedConfig } from "solid-js";
import { hydrate as take, render } from "solid-js/web";

export default (el, Component, props, { id, hydrate }) => {
  const [now, set] = createSignal(props);
  const draw = () => createComponent(Component, mergeProps(now));
  if (hydrate) {
    // solid hydrates one root per page and is done at the first event: each island is a page of its own to it
    globalThis._$HY = { events: [], completed: new WeakSet(), r: {}, fe() {} };
    sharedConfig.done = false;
  }
  const dispose = hydrate ? take(draw, el, { renderId: id + "-" }) : render(draw, el);
  return { update: (next) => void set(() => next), unmount: dispose };
};
`;

const server = `import { createComponent, mergeProps } from "solid-js";
import { renderToString } from "solid-js/web";

export default (Component, props, { id }) => {
  const html = renderToString(() => createComponent(Component, mergeProps(() => props)), { renderId: id + "-" });
  // what a resource left for the browser is a script of solid's own, which needs a runtime no page has
  if (/<script[^>]*>[^<]*_\\$HY/.test(html)) throw new Error("it asks for a resource while it is rendered on the server: ask for the data in the page's loader and pass it as a prop, or draw the island with client=\\"only\\"");
  return { html };
};
`;

// On the server a node of Solid's is an object with its HTML under `t`, and any
// object with a `t` was taken for one: {"t": "<script>..."} in a prop, where a
// string was meant, was written as it is. Solid's own nodes are given a symbol,
// which no data has, and an object without it is refused as React refuses it.
// The build stops on a solid-js whose server files are not written this way:
// what is not known to be closed is not served
const MARK = 'Symbol.for("borgo.solid.node")';
const READ = 'if (t === "object") return node.t;';
export const markNodes = (source: string): string => {
  let code = source.replaceAll("\r\n", "\n");
  // the file of solid-js/web, which also draws elements, and that of solid-js
  const web = code.includes("function ssrElement(");
  const nodes = web ? 3 : 2;
  const reads = code.split(READ).length - 1;
  const touched = code.match(/\.t\b/g)?.length ?? 0;
  let made = 0;
  code = code.replace(/(\{\s*)(t(?=\s*\})|t: )/g, (_, open, field) => (made++, `${open}[${MARK}]: true, ${field}`));
  if (made !== nodes || reads !== 1 || touched !== 1) throw new Error(`this version of solid-js writes HTML on the server in a way the adapter does not know (${made} of ${nodes} nodes, ${reads} and ${touched} reads of 1), and a prop could be taken for HTML`);
  // a spread and a <Dynamic> take names from data: the versions that check them
  if (web && !(code.includes("  checkTag(tag);") && code.includes("attrName(prop, false)") && code.includes("INVALID_NAME.test(raw)"))) throw new Error("this version of solid-js does not check the names of the elements and attributes it writes on the server: update solid-js");
  return code.replace(READ, () => `if (t === "object") { if (node[${MARK}]) return node.t; throw new Error("an object is not something Solid can show (its keys: " + Object.keys(node).slice(0, 5).join(", ") + ")"); }`);
};

export function solid(): IslandAdapter {
  return defineAdapter({
    name: "solid",
    extensions: [".solid.tsx", ".solid.jsx"],
    needs: { "solid-js": "1.9", "babel-preset-solid": "1.9", "@babel/core": "7" },
    client,
    server,
    rewrites: [
      // what both files put between two texts
      { has: "<!--!$-->", at: /^solid-js\/(?:web\/)?dist\/server\./, rewrite: markNodes },
    ],
    never: [/^@babel\/(?:core|parser|standalone)\//, /^babel-(?:preset-solid|plugin-jsx-dom-expressions)\//],
    async compile({ path, code, target, load }) {
      const { transformAsync } = await load("@babel/core");
      const preset = await load("babel-preset-solid");
      const done = await transformAsync(code, {
        filename: path,
        babelrc: false,
        configFile: false,
        highlightCode: false,
        parserOpts: { plugins: path.endsWith(".tsx") ? ["jsx", "typescript"] : ["jsx"] },
        presets: [[preset.default ?? preset, { generate: target === "client" ? "dom" : "ssr", hydratable: true }]],
      });
      return { code: done.code, loader: path.endsWith(".tsx") ? "ts" : "js" };
    },
  });
}

export default solid;
