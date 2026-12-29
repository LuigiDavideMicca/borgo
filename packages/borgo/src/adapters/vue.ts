// Vue 3 single-file components: islands/Chart.vue
import { relative } from "node:path";
import { defineAdapter, type IslandAdapter } from "./index";
import { propsTypes, styleRefusal, typeArgument } from "./props-types";

// Vue trusts the keys of what a component is given: one it does not declare is
// an attribute of its root element - ".innerHTML" and "onclick" too - and an
// object that says __v_isVNode is a node of Vue's. Props are data that may come
// from anywhere, so a component gets the ones it declares, and nothing else
const given = `
const declared = new WeakMap();
// the names of a component's props as Vue reads them: its own, those it extends and those of its mixins
const namesOf = (component) => {
  const known = declared.get(component);
  if (known) return known;
  const names = new Set();
  declared.set(component, names);
  const own = component.props;
  for (const name of Array.isArray(own) ? own : Object.keys(own ?? {})) names.add(camelize(name));
  if (typeof component !== "function") for (const other of [component.extends, ...(component.mixins ?? [])]) if (other) for (const name of namesOf(other)) names.add(name);
  return names;
};
// what h() reads for itself, declared or not
const RESERVED = /^(?:|\\$.*|key|ref|ref_for|ref_key|onVnode[A-Z].*)$/;
const refuseNodes = (value) => {
  if (value === null || typeof value !== "object") return;
  for (const key of Object.keys(value)) {
    if (key.startsWith("__v_")) throw new Error("a prop holds " + key + ", which is how Vue knows what it made itself: that is not data");
    refuseNodes(value[key]);
  }
};
const given = (Component, props, warn) => {
  const names = namesOf(Component.__vccOpts ?? Component);
  const taken = {};
  const left = [];
  for (const key of Object.keys(props)) {
    const name = camelize(key);
    if (names.has(name) && !RESERVED.test(name)) refuseNodes((taken[name] = props[key]));
    else left.push(key);
  }
  if (process.env.NODE_ENV !== "production" && left.length) warn(left.join(", ") + (left.length === 1 ? " is not a prop the component declares, and is" : " are not props the component declares, and are") + " not given: a class, an id or a listener does not fall through to its root element");
  return taken;
};
`;

const client = `import { camelize, createApp, createSSRApp, h, shallowRef } from "vue";
${given}
export default (el, Component, props, { id, hydrate, report, warn }) => {
  const now = shallowRef(props);
  const app = (hydrate ? createSSRApp : createApp)({ render: () => h(Component, given(Component, now.value, warn), null) });
  app.config.idPrefix = id;
  app.config.errorHandler = report;
  app.mount(el);
  return { update: (next) => void (now.value = next), unmount: () => app.unmount() };
};
`;

const server = `import { camelize, createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
${given}
export default async (Component, props, { id, warn }) => {
  const app = createSSRApp({ render: () => h(Component, given(Component, props, warn), null) });
  app.config.idPrefix = id;
  // on the server vue prints what a component throws and goes on without it
  let failed;
  app.config.errorHandler = (error) => void (failed ??= { error });
  const context = {};
  const html = await renderToString(app, context);
  if (failed) throw failed.error;
  if (Object.keys(context.__teleportBuffers ?? {}).length) throw new Error("it draws a <Teleport> while it is rendered on the server, outside of the element that is its own: draw it once mounted");
  return { html };
};
`;

export type VueAdapterOptions = {
  // false: no component of the app is written with the Options API, and the
  // code for it is left out of the browser's files
  optionsApi?: boolean;
};

export function vue(options: VueAdapterOptions = {}): IslandAdapter {
  return defineAdapter({
    name: "vue",
    extensions: [".vue"],
    needs: { vue: "3.5" },
    client,
    server,
    define: {
      __VUE_OPTIONS_API__: options.optionsApi === false ? "false" : "true",
      __VUE_PROD_DEVTOOLS__: "false",
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
    },
    async compile({ path, code, target, dev, root, load }) {
      const { parse, compileScript, compileTemplate, compileStyleAsync } = await load("vue/compiler-sfc");
      const { descriptor, errors } = parse(code, { filename: path });
      if (errors.length) throw errors[0];
      const id = Bun.hash(relative(root, path).replaceAll("\\", "/")).toString(16).padStart(8, "0").slice(-8);
      const ssr = target === "server";
      const scoped = descriptor.styles.some((s: { scoped?: boolean }) => s.scoped);
      const block = [descriptor.template, descriptor.script, descriptor.scriptSetup, ...descriptor.styles].find((b) => b?.src);
      if (block) throw new Error(`its <${block.type} src="${block.src}"> names another file: write the block in the component, or import the file from its script`);
      const template = {
        id,
        filename: path,
        scoped,
        slotted: descriptor.slotted,
        isProd: !dev,
        ssr,
        ssrCssVars: descriptor.cssVars,
        compilerOptions: scoped ? { scopeId: `data-v-${id}` } : {},
      };
      let ts = false;
      let out = "";
      if (descriptor.script || descriptor.scriptSetup) {
        const script = compileScript(descriptor, { id, isProd: !dev, inlineTemplate: true, genDefaultAs: "_sfc_", templateOptions: template });
        ts = script.lang === "ts" || script.lang === "tsx";
        out = script.content;
      } else out = "const _sfc_ = {};";
      // <script setup> has its template inside; any other component is given it here
      if (descriptor.template && !descriptor.scriptSetup) {
        const done = compileTemplate({ ...template, source: descriptor.template.content, ast: descriptor.template.ast });
        if (done.errors.length) throw typeof done.errors[0] === "string" ? new Error(done.errors[0]) : done.errors[0];
        out += `\n${done.code.replace(/\nexport (function|const) (render|ssrRender)/, "\n$1 $2")}\n_sfc_.${ssr ? "ssrRender = ssrRender" : "render = render"};`;
      }
      const css: string[] = [];
      const modules: Record<string, unknown> = {};
      for (const style of descriptor.styles) {
        const refused = styleRefusal(style.lang ? `lang="${style.lang}"` : "");
        if (refused) throw new Error(refused);
        const done = await compileStyleAsync({ source: style.content, filename: path, id: `data-v-${id}`, scoped: !!style.scoped, modules: !!style.module, isProd: !dev });
        if (done.errors.length) throw done.errors[0];
        css.push(done.code);
        if (style.module) modules[typeof style.module === "string" ? style.module : "$style"] = done.modules;
      }
      if (scoped) out += `\n_sfc_.__scopeId = "data-v-${id}";`;
      if (Object.keys(modules).length) out += `\n_sfc_.__cssModules = ${JSON.stringify(modules)};`;
      if (dev) out += `\n_sfc_.__file = ${JSON.stringify(relative(root, path).replaceAll("\\", "/"))};`;
      return { code: `${out}\nexport default _sfc_;\n`, loader: ts ? "ts" : "js", ...(css.length ? { css: css.join("\n") } : {}) };
    },
    props: ({ path, code, to }) => {
      const blocks = [...code.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script\s*>/gi)];
      return blocks.some((b) => /\blang\s*=\s*["']?tsx?\b/.test(b[1]!)) ? propsTypes(blocks.map((b) => b[2]!), typeArgument("defineProps"), path, to) : null;
    },
  });
}

export default vue;
