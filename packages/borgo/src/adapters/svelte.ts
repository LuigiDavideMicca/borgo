// Svelte 5: islands/Chart.svelte
import { defineAdapter, type IslandAdapter } from "./index";
import { annotated, madeAtTop, propsTypes, scriptBlocks, styleRefusal } from "./props-types";

// on the server a rune compiles to the plain value it holds
const RUNES = ["$state", "$state.raw"];

// a key that begins with $$ is Svelte's own word to a component - its slots,
// its listeners - and no prop: what comes as data has none
const data = `
const data = (props, warn) => {
  const own = Object.keys(props).filter((key) => key.startsWith("$$"));
  if (!own.length) return props;
  if (process.env.NODE_ENV !== "production") warn(own.join(", ") + ": a name that begins with $$ is Svelte's own, and is not given");
  return Object.fromEntries(Object.entries(props).filter(([key]) => !key.startsWith("$$")));
};
`;

const client = `import { hydrate as take, mount, unmount } from "svelte";
import { createSubscriber } from "svelte/reactivity";
${data}
export default (el, Component, props, { id, hydrate, warn }) => {
  let now = data(props, warn);
  let moved;
  // the component reads its props through this: new ones are read again, and nothing is mounted twice
  const read = createSubscriber((update) => ((moved = update), () => (moved = undefined)));
  const live = new Proxy({}, {
    get: (_, key) => (read(), now[key]),
    has: (_, key) => (read(), key in now),
    ownKeys: () => (read(), Reflect.ownKeys(now)),
    getOwnPropertyDescriptor: (_, key) => (read(), Object.hasOwn(now, key) ? { value: now[key], enumerable: true, configurable: true } : undefined),
  });
  const app = (hydrate ? take : mount)(Component, { target: el, props: live, ...(hydrate ? {} : { idPrefix: id }) });
  return {
    update: (next) => ((now = data(next, warn)), moved?.()),
    unmount: () => unmount(app),
  };
};
`;

const server = `import { render } from "svelte/server";
${data}
export default (Component, props, { id, warn }) => {
  const { body, head } = render(Component, { props: data(props, warn), idPrefix: id });
  return { html: body, head };
};
`;

export function svelte(): IslandAdapter {
  return defineAdapter({
    name: "svelte",
    extensions: [".svelte"],
    modules: [".svelte.ts", ".svelte.js"],
    needs: { svelte: "5.7" },
    client,
    server,
    never: [/^svelte\/(?:src\/)?compiler\//],
    async compile({ path, code, target, dev, root, load, warn }) {
      const { compile, compileModule } = await load("svelte/compiler");
      const common = { filename: path, rootDir: root, generate: target, dev };
      if (!path.endsWith(".svelte")) {
        const js = path.endsWith(".ts") ? new Bun.Transpiler({ loader: "ts", target: target === "client" ? "browser" : "bun" }).transformSync(code) : code;
        return { code: compileModule(js, common).js.code, state: madeAtTop(code, RUNES) };
      }
      for (const [, attrs] of code.matchAll(/<style\b([^>]*)>/gi)) {
        const refused = styleRefusal(attrs!);
        if (refused) throw new Error(refused);
      }
      const { js, css, warnings } = compile(code, { ...common, css: "external" });
      for (const w of warnings ?? []) warn(`${String(w.message).split("\n")[0]}${w.start ? ` (line ${w.start.line})` : ""}`);
      const shared = scriptBlocks(code).filter((b) => /\bmodule\b/.test(b.attrs));
      return { code: js.code, state: shared.flatMap((b) => madeAtTop(b.text, RUNES)), ...(css?.code ? { css: css.code } : {}) };
    },
    props: ({ path, code, to }) => {
      const blocks = scriptBlocks(code);
      return blocks.some((b) => /\blang\s*=\s*["']?ts\b/.test(b.attrs)) ? propsTypes(blocks.map((b) => b.text), annotated("$props"), path, to) : null;
    },
  });
}

export default svelte;
