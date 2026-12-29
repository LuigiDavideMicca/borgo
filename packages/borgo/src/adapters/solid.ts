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

export function solid(): IslandAdapter {
  return defineAdapter({
    name: "solid",
    extensions: [".solid.tsx", ".solid.jsx"],
    needs: { "solid-js": "1.9", "babel-preset-solid": "1.9", "@babel/core": "7" },
    client,
    server,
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
