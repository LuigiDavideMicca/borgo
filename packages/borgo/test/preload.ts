// Loaded before every test file (bunfig.toml, [test] preload). `bun test` runs all the files in ONE process, and
// a module is loaded once: react-dom and its scheduler are loaded by the first file that asks for them, and keep
// for the rest of the run what they read as they loaded -
//   - `setTimeout` (react-dom's scheduleTimeout, the scheduler's localSetTimeout), and
//   - `reportError` (where React says an error it recovered from).
// A file that registers happy-dom first makes those the ones of ITS window, and a window that is taken away
// runs no timer again: in every file after it React's timeouts never fire and its recovered errors go to a
// function nobody of that file set. Which files fail is then the order of the files, which is the order of the
// directory: one on Linux, another on Windows (27/12: boundaries-dom after use-hydrated, 35 failures on both
// systems once the order is the same; 67 in the whole suite on Linux).
// So, whatever window is registered: the timers are the runtime's own, which outlive every window, and
// `reportError` is one function for the whole run that hands on to whatever the file at work set last.
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const timers = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
let report: unknown = (globalThis as { reportError?: unknown }).reportError;
const forward = function reportError(this: unknown, error: unknown) {
  if (typeof report === "function") return (report as (error: unknown) => void).call(globalThis, error);
  throw error;
};
const pin = () => {
  Object.assign(globalThis, timers);
  const now = Object.getOwnPropertyDescriptor(globalThis, "reportError");
  if (now && "value" in now && now.value !== forward) report = now.value;
  Object.defineProperty(globalThis, "reportError", { configurable: true, enumerable: true, get: () => forward, set: (f) => void (f !== forward && (report = f)) });
};
pin();
const register = GlobalRegistrator.register.bind(GlobalRegistrator);
GlobalRegistrator.register = ((options?: Parameters<typeof GlobalRegistrator.register>[0]) => {
  register(options);
  pin();
}) as typeof GlobalRegistrator.register;
