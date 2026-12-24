// Every switch of the renderer is read here and nowhere else, so that a config
// key can take the place of the environment without a second place to change.
//
//   BORGO_SSR=react         pages are rendered by react-dom/server, as in 1.x.
//                           Unset (or anything else): by borgo's own renderer
//                           (./engine.js), and by react-dom/server only what
//                           that does not take
//   BORGO_SSR_STATIC=1      `borgo start` loads the app's .tsx/.jsx through the
//                           static-segment transform (./transform.js), from the
//                           cache a `borgo build` with the same variable left.
//                           Not the default: its loader costs a boot some
//                           milliseconds per module (docs/performance.md)
//   BORGO_ENGINE=2          at `borgo build` and at `borgo start`: a page that exports
//                           `hydrate = false` is rendered as server components, and
//                           its islands have an id scope each
//   BORGO_SSR_STATS=<path>  one JSON file per render process, <path>.<pid>.json:
//                           how many renders each route got from which renderer,
//                           and the routes handed back to react-dom/server, with why
export type RendererSwitches = {
  renderer: "string" | "react";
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
};

//
// The renderer is compared with react-dom/server's production build and runs
// beside that build only: under `borgo dev`, or a `borgo start` with NODE_ENV
// set to something else, react is its development build, which writes other
// bytes (the message of a failed boundary) - there pages render with
// react-dom/server whatever BORGO_SSR says.
export function rendererSwitches(env: Record<string, string | undefined> = process.env): RendererSwitches {
  const renderer = env.BORGO_SSR !== "react" && env.NODE_ENV === "production" ? "string" : "react";
  return {
    renderer,
    staticSegments: renderer === "string" && env.BORGO_SSR_STATIC === "1",
    statsPrefix: env.BORGO_SSR_STATS || undefined,
    prewarm: env.BORGO_SSR !== "react" && env.BORGO_SSR_STATIC === "1",
    islandScope: renderer === "string" && env.BORGO_ENGINE === "2",
    islandScopeBuild: env.BORGO_ENGINE === "2",
  };
}
