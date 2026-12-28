// What a page under borgo dev says of an error: to the developer, in the overlay, and to borgo dev, which answers
// with the panel. Apart from dev-client.ts, which holds it for a hydrated page, so that the entry of a server page
// (boundaries.ts, boundaryEntrySource) reaches it without the rest of a hydrated page's runtime.
import { showOverlay, wireOverlay } from "./client-overlay";

// an error nothing caught, sent to borgo dev, which knows the source the
// built file came from: it answers with the panel - the frame in the app's
// own file, the lines around it, what React said did not match - and keeps
// the record for /__borgo/dev/errors.json. The plain notice is what is shown
// until it answers, and all that is shown if it does not
type Reported = { name?: string; message: string; stack?: string; causes: { name: string; message: string }[] };

function reported(value: unknown, fallback: string): Reported {
  const causes: Reported["causes"] = [];
  let cause: unknown = (value as { cause?: unknown } | null)?.cause;
  for (let depth = 0; cause != null && depth < 8; depth++) {
    const c = cause as { name?: unknown; message?: unknown; cause?: unknown };
    causes.push({ name: typeof c.name === "string" ? c.name : "cause", message: typeof c.message === "string" ? c.message : String(cause) });
    cause = c.cause;
  }
  const e = value as { name?: unknown; message?: unknown; stack?: unknown } | null;
  if (e && typeof e.message === "string") {
    return { name: typeof e.name === "string" ? e.name : "Error", message: e.message, stack: typeof e.stack === "string" ? e.stack : undefined, causes };
  }
  return { message: value === undefined || value === null ? fallback : String(value), causes };
}

let showing = 0;

// the session's token, which the server wrote into this page's own document
// when the page was the developer's; "" on anybody else's, whose mark is 1
export const token = (): string => {
  const mark = (window as { __BORGO_DEV__?: unknown }).__BORGO_DEV__;
  return typeof mark === "string" ? mark : "";
};

// what React handed over as recovered from while hydrating (mount.ts): said
// first, as what it is, and not said again when the same error reaches the
// window's listener a moment later
const said = new WeakSet<object>();
export function noteRecovered(error: unknown): void {
  if (typeof error !== "object" || error === null || !/hydrat/i.test(String((error as { message?: unknown }).message ?? ""))) return;
  reportDevError("hydration", error, "");
  said.add(error);
}

export function reportDevError(kind: "client" | "rejection" | "hydration", value: unknown, fallback: string): void {
  if (kind !== "hydration" && typeof value === "object" && value !== null && said.delete(value)) return;
  const error = reported(value, fallback);
  const mine = ++showing;
  // the stack of V8 begins with the message; Firefox's and Safari's have the places alone
  const stack = error.stack ?? "";
  showOverlay(kind === "rejection" ? "unhandled rejection" : "client error", stack.includes(error.message) && stack ? stack : `${error.name ? `${error.name}: ` : ""}${error.message}\n${stack}`.trimEnd());
  // a page that was given no token is not the developer's: it keeps the
  // notice above, and asks the server for nothing
  if (!token()) return;
  fetch("/__borgo/dev/error", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Borgo-Dev": token() },
    body: JSON.stringify({ kind, ...error, route: `GET ${location.pathname}${location.search}` }),
  })
    .then((res) => {
      if (res.status !== 403) return res.ok ? res.json() : null;
      // an error with no source to it, and nothing that said why
      const notice = document.getElementById("borgo-overlay");
      if (notice && mine === showing) notice.querySelector("pre")?.append("\n\nborgo dev refused this page's report, so the place in the source is not shown. A page of an earlier session is loaded again by itself; if this one stays, reload it.");
      return null;
    })
    .then((answer: { html?: string; text?: string } | null) => {
      // a later error has the screen, or the notice was dismissed
      const notice = document.getElementById("borgo-overlay");
      if (!answer?.html || mine !== showing || !notice) return;
      const panel = document.createElement("div");
      panel.id = "borgo-overlay";
      panel.style.cssText = "position:fixed;inset:0;z-index:99999;overflow:auto;background:#221b16";
      // markup made by borgo dev from the error, every word of it escaped there;
      // it carries no script and no handler
      panel.innerHTML = answer.html;
      // under a policy that takes a style by its nonce, the panel's is given
      // the page's: an element made here, since one parsed from markup has none
      const nonce = (document.querySelector("script[nonce]") as HTMLScriptElement | null)?.nonce;
      if (nonce) {
        for (const parsed of panel.querySelectorAll("style")) {
          const style = document.createElement("style");
          style.nonce = nonce;
          style.textContent = parsed.textContent;
          parsed.replaceWith(style);
        }
      }
      notice.replaceWith(panel);
      wireOverlay(panel, token(), answer.text ?? "", () => panel.remove());
    })
    .catch(() => {});
}

export function attachDevOverlay() {
  window.addEventListener("error", (event) => {
    reportDevError("client", event.error, event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportDevError("rejection", event.reason, "a promise was rejected with no reason");
  });
}

// An error a server page's boundary caught (boundary-runtime.js: the notice is on screen): the same report, with
// the components React was rendering as more of its stack, so that the panel names the app's own file
export function reportBoundaryError(error: unknown, info: unknown): void {
  const e = error as { name?: unknown; message?: unknown; stack?: unknown; cause?: unknown } | null;
  const components = (info as { componentStack?: unknown } | null)?.componentStack;
  if (!e || typeof e.message !== "string" || typeof components !== "string") return reportDevError("client", error, "a component threw");
  reportDevError("client", { name: e.name, message: e.message, stack: String(e.stack ?? e.message) + components, cause: e.cause }, "");
}
