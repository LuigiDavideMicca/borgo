// Every switch of the renderer is read here and nowhere else, so that a config
// key can take the place of the environment without a second place to change.
//
//   BORGO_SSR=string        pages are rendered by borgo's own renderer (./engine.js);
//                           react-dom/server renders what it does not take
//   BORGO_SSR_STATIC=1      `borgo start` loads the app's .tsx/.jsx through the
//                           static-segment transform (./transform.js)
//   BORGO_SSR_STATS=<path>  one JSON file per render process, <path>.<pid>.json:
//                           how many renders each route got from which renderer,
//                           and the routes handed back to react-dom/server, with why
export type RendererSwitches = {
  renderer: "string" | "react";
  staticSegments: boolean;
  statsPrefix: string | undefined;
};

//
// The renderer is compared with react-dom/server's production build and runs
// beside that build only: under `borgo dev`, or a `borgo start` with NODE_ENV
// set to something else, react is its development build, which writes other
// bytes (the message of a failed boundary) - there pages render with
// react-dom/server whatever BORGO_SSR says.
export function rendererSwitches(env: Record<string, string | undefined> = process.env): RendererSwitches {
  const renderer = env.BORGO_SSR === "string" && env.NODE_ENV === "production" ? "string" : "react";
  return {
    renderer,
    staticSegments: renderer === "string" && env.BORGO_SSR_STATIC === "1",
    statsPrefix: env.BORGO_SSR_STATS || undefined,
  };
}
