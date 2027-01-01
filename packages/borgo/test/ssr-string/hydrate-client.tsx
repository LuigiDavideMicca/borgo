// The browser half of e2e/ssr-string-hydrate.e2e.ts: hydrates one case of the corpus with development
// React and keeps everything React says about it.
import { hydrateRoot } from "react-dom/client";
import { cases } from "./corpus";

const w = window as any;
const log: string[] = (w.__LOG = []);
console.error = (...a: unknown[]) => {
  log.push("console.error: " + a.map((x) => (x instanceof Error ? x.message : String(x))).join(" ").slice(0, 400));
};
console.warn = (...a: unknown[]) => {
  log.push("console.warn: " + a.map(String).join(" ").slice(0, 400));
};
window.addEventListener("error", (e) => log.push("window.error: " + e.message));
const c = cases.find((x) => x.name === w.__CASE)!;
// early mode: the bundle is in <head> and async, so hydration starts while the document is still streaming
if (w.__EARLY) while (!document.getElementById("root")?.firstChild) await new Promise((r) => setTimeout(r, 2));
const root = document.getElementById("root")!;
w.__BEFORE = root.innerHTML;
w.__PENDING_AT_HYDRATE = root.innerHTML.includes("<!--$?-->") && document.readyState === "loading";
if (w.__MODE === "hydrate")
  hydrateRoot(root, c.el(), { onRecoverableError: (e: any) => log.push("recoverable: " + String(e?.message).slice(0, 300)) });
w.__READY = true;
