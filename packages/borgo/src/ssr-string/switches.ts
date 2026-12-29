// Every switch of the renderer is read here and nowhere else, so that a config
// key can take the place of the environment without a second place to change.
//
//   BORGO_SSR=borgo         pages are rendered by borgo's own renderer
//                           (./engine.js), and by react-dom/server only what
//                           that does not take. Opt-in: nothing of it runs for
//                           an app that does not ask
//   BORGO_SSR=react         pages are rendered by react-dom/server, as in 1.x:
//                           the default, written out. Unset is the same, except
//                           beside BORGO_ENGINE=2 (below). Any other value is
//                           refused at boot (ssrMistake) and never guessed
//   BORGO_SSR_STATIC=1      `borgo start` loads the app's .tsx/.jsx through the
//                           static-segment transform (./transform.js), from the
//                           cache a `borgo build` with the same variable left.
//                           Only with BORGO_SSR=borgo. Not the default: its
//                           loader costs a boot some milliseconds per module
//                           (docs/performance.md)
//   BORGO_ENGINE=2          at `borgo build` and at `borgo start`: a page that exports
//                           `hydrate = false` is rendered as server components, and
//                           its islands have an id scope each. That is borgo's
//                           renderer's work, so with BORGO_SSR unset the variable
//                           brings the renderer for those pages, and for those
//                           alone: a page that hydrates stays react-dom/server's.
//                           With BORGO_SSR=react it brings nothing, and the
//                           pages render as without it
//   BORGO_NAVIGATION=1      with BORGO_ENGINE=2, at `borgo build` and at `borgo start`:
//                           the templates of a navigation by data between server
//                           pages, and the endpoint that answers one
//                           (docs/design/navigation-format.md). In the making:
//                           no page asks for an answer yet
//   BORGO_SSR_STATS=<path>  one JSON file per render process, <path>.<pid>.json:
//                           how many renders each route got from which renderer,
//                           and the routes handed back to react-dom/server, with why
export type RendererSwitches = {
  // "string": borgo's renderer is in this process, for the pages `hydrated` says
  renderer: "string" | "react";
  // BORGO_SSR=borgo: borgo's renderer draws the pages that hydrate too. False with BORGO_ENGINE=2 alone, where
  // it draws only the pages that export `hydrate = false`
  hydrated: boolean;
  staticSegments: boolean;
  statsPrefix: string | undefined;
  // `borgo build` runs the transform over the app and leaves what it made in .borgo/ssr-segments.json. A build
  // does not have to run with NODE_ENV=production to be the build of a production server, so this one does not ask
  prewarm: boolean;
  // BORGO_ENGINE=2: a page that exports `hydrate = false` is rendered as server components (never hydrated: no
  // text separators, async components, cache()), and each <Island> on it is a root with an id scope of its own.
  // Needs the renderer, and a build made with the same variable (islandScopeBuild), whose islands read the scope
  islandScope: boolean;
  islandScopeBuild: boolean;
  navigationBuild: boolean;
  // ...and the render process of what that build made answers a navigation (navigation-server.ts). An export has none
  navigation: boolean;
};

// What BORGO_SSR may be. One spelling each: a value that is neither is a mistake somebody should hear of at boot,
// not a renderer picked for them
export const SSR_VALUES = ["borgo", "react"] as const;
export function ssrMistake(env: Record<string, string | undefined> = process.env): string | null {
  const value = env.BORGO_SSR;
  if (value === undefined || value === "" || (SSR_VALUES as readonly string[]).includes(value)) return null;
  return `BORGO_SSR is ${JSON.stringify(value)}, which names no renderer: set BORGO_SSR=borgo for borgo's own page renderer, BORGO_SSR=react for react-dom/server, or leave it unset (react-dom/server) [BORGO_E2004]`;
}

//
// Opt-in: with nothing set every page is react-dom/server's, as in 1.x, and
// nothing of the renderer is loaded.
//
// The renderer is compared with react-dom/server's production build and runs
// beside that build only: under `borgo dev`, or a `borgo start` with NODE_ENV
// set to something else, react is its development build, which writes other
// bytes (the message of a failed boundary) - there pages render with
// react-dom/server whatever BORGO_SSR says.
export function rendererSwitches(env: Record<string, string | undefined> = process.env): RendererSwitches {
  const production = env.NODE_ENV === "production";
  const asked = env.BORGO_SSR === "borgo";
  const engine = env.BORGO_ENGINE === "2";
  // server pages are the renderer's work: the engine's variable alone brings it, for them
  const forServerPages = engine && (env.BORGO_SSR === undefined || env.BORGO_SSR === "");
  const renderer = production && (asked || forServerPages) ? "string" : "react";
  return {
    renderer,
    hydrated: production && asked,
    staticSegments: production && asked && env.BORGO_SSR_STATIC === "1",
    statsPrefix: env.BORGO_SSR_STATS || undefined,
    prewarm: asked && env.BORGO_SSR_STATIC === "1",
    islandScope: renderer === "string" && engine,
    islandScopeBuild: engine,
    navigationBuild: engine && env.BORGO_NAVIGATION === "1",
    navigation: renderer === "string" && engine && env.BORGO_NAVIGATION === "1" && env.BORGO_STATIC !== "1",
  };
}
