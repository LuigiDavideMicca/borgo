// Every switch of Intarsio, borgo's own page renderer and server-component engine, is decided here and nowhere
// else. An app says what it wants in three places, and the first that speaks is heard (chooseEngine):
//
//   --intarsio              on borgo dev, build, export and check: BORGO_ENGINE=2 with BORGO_SSR=borgo
//   the variables           below, as they are
//   package.json            "borgo": { "engine": "intarsio" | "react", "navigation": true }
//
// `borgo build` writes down what it was made with, and `borgo start` follows that (startWords): it needs neither
// the flag nor a variable, and refuses one that says something else. The files are engine-record.ts's.
//
// The variables, which are also the words the choice is kept in:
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
//                           pages, the endpoint that answers one and
//                           the router that asks (docs/design/navigation-format.md)
//   BORGO_DEV_COMPARE=0     under `borgo dev`, where this renderer draws: react-dom does not draw each page a second
//                           time, so its warnings are not said and nothing is compared (second-drawing.ts)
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
  // an export and borgo dev: the first pages of a server are react-dom/server's while the renderer loads. Here they
  // are the pages everybody gets, or the one the developer is looking at
  waits: boolean;
  // react-dom draws each page once more, to be compared with this renderer's (second-drawing.ts). Whether this is
  // borgo dev, which alone does it, is the server's to know (`dev`): no NODE_ENV says so
  compared: boolean;
};

// What BORGO_SSR may be. One spelling each: a value that is neither is a mistake somebody should hear of at boot,
// not a renderer picked for them
export const SSR_VALUES = ["borgo", "react"] as const;
export function ssrMistake(env: Record<string, string | undefined> = process.env): string | null {
  const value = env.BORGO_SSR;
  if (value === undefined || value === "" || (SSR_VALUES as readonly string[]).includes(value)) return null;
  return `BORGO_SSR is ${JSON.stringify(value)}, which names no renderer: set BORGO_SSR=borgo for borgo's own page renderer, BORGO_SSR=react for react-dom/server, or leave it unset (react-dom/server) [BORGO_E2004]`;
}

export type EngineName = "BORGO_ENGINE" | "BORGO_SSR" | "BORGO_SSR_STATIC" | "BORGO_NAVIGATION";
// each with what it asks, or "" where it asks nothing
export type EngineWords = Record<EngineName, string>;
type Env = Record<string, string | undefined>;
const WORDS: Record<EngineName, readonly string[]> = { BORGO_ENGINE: ["2"], BORGO_SSR: SSR_VALUES, BORGO_SSR_STATIC: ["1"], BORGO_NAVIGATION: ["1"] };
const NAMES = Object.keys(WORDS) as EngineName[];
const word = (name: EngineName, value: string | undefined): string => (value !== undefined && WORDS[name].includes(value) ? value : "");
export const INTARSIO_FLAG = "--intarsio";

// "borgo" of package.json, once settingMistake has nothing to say of it
export type EngineSetting = { engine?: "intarsio" | "react"; navigation?: boolean };
const HOW = 'write "borgo": { "engine": "intarsio" }, or "react" in its place, and "navigation": true only beside "intarsio" [BORGO_E2005]';
const shown = (value: unknown) => (JSON.stringify(value) ?? String(value)).slice(0, 80);
export function settingMistake(setting: unknown): string | null {
  if (setting === undefined) return null;
  const at = '"borgo" in package.json';
  if (typeof setting !== "object" || setting === null || Array.isArray(setting)) return `${at} is ${shown(setting)}, which is not an object: ${HOW}`;
  const odd = Object.keys(setting).find((key) => key !== "engine" && key !== "navigation");
  if (odd !== undefined) return `${at} has ${shown(odd)}, which is not a setting: ${HOW}`;
  const { engine, navigation } = setting as Record<string, unknown>;
  if (engine !== undefined && engine !== "intarsio" && engine !== "react") return `${at} has "engine": ${shown(engine)}, which names no engine: ${HOW}`;
  if (navigation !== undefined && typeof navigation !== "boolean") return `${at} has "navigation": ${shown(navigation)}, which is neither true nor false: ${HOW}`;
  if (navigation && engine !== "intarsio") return `${at} has "navigation": true without "engine": "intarsio", and only Intarsio's pages are navigated by data: ${HOW}`;
  return null;
}

// What an app asks for. BORGO_ENGINE and BORGO_SSR are one question: where one of the two is set, package.json's
// "engine" is not heard. Navigation is a question of its own
export function chooseEngine({ flag, env, setting }: { flag?: boolean; env: Env; setting?: EngineSetting }): EngineWords {
  const words = Object.fromEntries(NAMES.map((name) => [name, word(name, env[name])])) as EngineWords;
  const engine = flag ? "intarsio" : env.BORGO_ENGINE || env.BORGO_SSR ? undefined : setting?.engine;
  if (engine === "intarsio") Object.assign(words, { BORGO_ENGINE: "2", BORGO_SSR: "borgo" });
  if (engine === "react") words.BORGO_SSR = "react";
  if (setting?.navigation && words.BORGO_ENGINE === "2" && !env.BORGO_NAVIGATION) words.BORGO_NAVIGATION = "1";
  return words;
}

// The record of a build, as text: null for one that was asked nothing, which leaves none and is what it always was
export function recordText(words: EngineWords): string | null {
  if (NAMES.every((name) => words[name] === "")) return null;
  return `${JSON.stringify({ version: 1, ...Object.fromEntries(NAMES.map((name) => [name, words[name]])) })}\n`;
}
// ...and read back: every name, no other, each with a value it can have. Anything else is null, and never guessed at
export function readRecord(text: string): EngineWords | null {
  try {
    const words = JSON.parse(text) as EngineWords;
    return recordText(words) === text && NAMES.every((name) => words[name] === "" || WORDS[name].includes(words[name])) ? (Object.fromEntries(NAMES.map((name) => [name, words[name]])) as EngineWords) : null;
  } catch {
    return null;
  }
}

// What a start runs with: what its build was made with. `record` is null for a build that wrote none, and the
// variables then decide, as they did before there was a record. One that says something else than the build is
// refused by its name - but for BORGO_SSR beside a build that was not asked for one (BORGO_ENGINE=2 alone), which
// wrote nothing that depends on it; and for BORGO_SSR=react, the way back from this renderer that needs no build:
// react-dom/server draws the pages, with the browser's files as they were built, and what only Intarsio does is off
// (`said`, for the operator: what that costs)
export function startWords({ flag, env, record }: { flag?: boolean; env: Env; record: EngineWords | null }): { words: EngineWords; said?: string } | { mistake: string } {
  const made = record ? NAMES.filter((name) => record[name]).map((name) => `${name}=${record[name]}`).join(" ") : "none of it";
  if (flag && (record?.BORGO_ENGINE !== "2" || record.BORGO_SSR !== "borgo")) {
    return { mistake: `${INTARSIO_FLAG} was given to borgo start, and this build was made with ${record ? made : "no engine of its own"}: run borgo build ${INTARSIO_FLAG}, or start without the flag [BORGO_E2006]` };
  }
  if (!record) return { words: chooseEngine({ env }) };
  const words = { ...record };
  const back = !flag && env.BORGO_SSR === "react" && record.BORGO_SSR !== "react";
  for (const name of NAMES) {
    const said = env[name];
    if (!said) continue;
    if (name === "BORGO_SSR" && (back || record[name] === "")) words[name] = word(name, said);
    else if (word(name, said) !== record[name]) {
      return { mistake: `${name} is ${shown(said)}, and this build was made with ${made}: borgo start follows its build, so take ${name} out of its environment, or run borgo build with it [BORGO_E2006]` };
    }
  }
  if (!back) return { words };
  Object.assign(words, { BORGO_SSR_STATIC: "", BORGO_NAVIGATION: "" });
  return { words, said: `BORGO_SSR=react: react-dom/server draws the pages of a build made with ${made}. They are the same pages, drawn slower: keep() keeps nothing, cache() calls its function each time, static segments are not used, and going from one server page to another loads a document. Take BORGO_SSR out of the environment to go back to Intarsio` };
}

// The words this process runs with, once chosen: they stand for the variables wherever process.env is asked. Not
// written into process.env, which a start hands to processes that may be of another build (borgo reload)
let held: EngineWords | null = null;
export const holdEngine = (words: EngineWords | null): void => void (held = words);
export const engineWords = (env: Env = process.env): EngineWords => (env === process.env && held) || chooseEngine({ env });

//
// Opt-in: with nothing set every page is react-dom/server's, as in 1.x, and
// nothing of the renderer is loaded.
//
// Under `borgo dev` react is its development build, and the renderer writes what
// that one writes (the message and the stacks of a failed boundary). The static
// segments and a navigation by data are a build's, and dev has neither.
function compareAsked(value: string | undefined): boolean {
  if (!value || value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  throw new Error(`borgo: BORGO_DEV_COMPARE: invalid value ${JSON.stringify(value)} (want "1"/"true" or "0"/"false"; unset means on)`);
}

export function rendererSwitches(from: Env = process.env): RendererSwitches {
  const env: Env = { ...from, ...(from === process.env ? held : null) };
  const production = env.NODE_ENV === "production";
  const asked = env.BORGO_SSR === "borgo";
  const engine = env.BORGO_ENGINE === "2";
  // server pages are the renderer's work: the engine's variable alone brings it, for them
  const forServerPages = engine && (env.BORGO_SSR === undefined || env.BORGO_SSR === "");
  const renderer = asked || forServerPages ? "string" : "react";
  return {
    renderer,
    hydrated: asked,
    staticSegments: production && asked && env.BORGO_SSR_STATIC === "1",
    statsPrefix: env.BORGO_SSR_STATS || undefined,
    prewarm: asked && env.BORGO_SSR_STATIC === "1",
    islandScope: renderer === "string" && engine,
    islandScopeBuild: engine,
    navigationBuild: engine && env.BORGO_NAVIGATION === "1",
    navigation: production && renderer === "string" && engine && env.BORGO_NAVIGATION === "1" && env.BORGO_STATIC !== "1",
    compared: renderer === "string" && compareAsked(env.BORGO_DEV_COMPARE),
    // (BORGO_DEV is borgo dev's own word to its processes: production-env.ts)
    waits: env.BORGO_DEV === "1" || env.BORGO_STATIC === "1",
  };
}
