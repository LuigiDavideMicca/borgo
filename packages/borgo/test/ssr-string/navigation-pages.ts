// The server pages of an app of this repository, as the server composes them (server.ts, composeElement): the page in
// its layouts, compiled with the templates of a navigation, islands registered. No build and no server: the data is
// handed in.
import { plugin } from "bun";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import * as React from "react";
import { csrfRuntime, registerCsrf, registerIslands, withCsrf, withI18n } from "../../src/internal";
import { registerTemplates, Segment } from "../../src/navigation-writer";
import { RUNTIME, transform } from "./engine";

export type Shown = { file: string; path: string; props: Record<string, unknown>; layouts?: Record<string, unknown>[]; i18n?: unknown };
export async function appPages(dir: string) {
  const root = dir.replace(/\\/g, "/").replace(/\/$/, "");
  const templates = new Map<string, unknown>();
  plugin({
    name: "the pages of an app",
    setup(build) {
      build.onLoad({ filter: /[\\/](pages|components|lib|islands)[\\/].*\.tsx$/ }, ({ path }) => {
        const source = readFileSync(path, "utf8");
        const file = path.replace(/\\/g, "/");
        if (!file.startsWith(root + "/") || file.includes("/node_modules/")) return { contents: source, loader: "tsx" };
        const t = transform(source, file, RUNTIME, null, null, { nav: true } as never);
        if (t.error) throw new Error(`${file}: ${t.error}`);
        if (!t.changed) return { contents: source, loader: "tsx" };
        registerTemplates(t.nav.templates);
        for (const [as, template] of t.nav.templates) templates.set(as, template);
        return { contents: t.code, loader: "tsx" };
      });
      // (an image imported by a page, as the build describes one)
      build.onLoad({ filter: /[\\/]images[\\/].*\.(png|jpe?g|webp|avif)$/ }, ({ path }) => ({ exports: { default: { src: `/assets/${basename(path)}`, width: 640, height: 480, blurDataURL: "data:image/png;base64,AA==", sources: ["webp", "png"].map((kind) => ({ type: `image/${kind}`, candidates: [320, 640].map((width) => [`/assets/${basename(path)}-${width}.${kind}`, width]) })) } }, loader: "object" }));
    },
  });
  registerCsrf({ createElement: React.createElement, createContext: React.createContext, useContext: React.useContext, Fragment: React.Fragment, useSyncExternalStore: React.useSyncExternalStore });
  const islands: Record<string, any> = {};
  if (existsSync(join(root, "islands"))) for (const file of readdirSync(join(root, "islands"))) islands[file.replace(/\.tsx$/, "")] = ((await import(join(root, "islands", file))) as { default: unknown }).default;
  registerIslands(islands, React.createElement);
  const module = async (file: string) => ((await import(join(root, "pages", file))) as { default: React.ComponentType<any> }).default;
  return {
    templates,
    // borgo's own contexts, which no component of the app provides
    own: new Set(Object.entries(csrfRuntime()!).flatMap(([name, value]) => (name === "react" ? [] : [value]))),
    async element({ file, path, props, layouts = [], i18n }: Shown): Promise<React.ReactElement> {
      let element: any = React.createElement(Segment, { name: file, address: path, fallback: null }, React.createElement(await module(file), props));
      const around: string[] = [];
      for (let at = dirname(file); ; at = dirname(at)) {
        const layout = at === "." ? "_layout.tsx" : `${at}/_layout.tsx`;
        if (existsSync(join(root, "pages", layout))) around.push(layout);
        if (at === ".") break;
      }
      for (const layout of around) element = React.createElement(Segment, { name: layout, address: "" }, React.createElement(await module(layout), layouts[around.length - 1 - around.indexOf(layout)] ?? null, element));
      return withI18n(withCsrf(element, "the-visitor-token"), i18n as never) as React.ReactElement;
    },
  };
}
