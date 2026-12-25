// What a page does under borgo dev and nowhere else: the overlay of an error
// nothing caught, and the go front's channel that says a file has changed.
// mount.ts reaches it behind NODE_ENV, so no production bundle holds it.
import { asProps, type ClientPageModule, type ClientRoute } from "./mount";
import { showOverlay, wireOverlay } from "./client-overlay";
import { isSlotFolder } from "./router";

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
const token = (): string => {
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
  showOverlay(kind === "rejection" ? "unhandled rejection" : "client error", error.stack ?? error.message);
  // a page that was given no token is not the developer's: it keeps the
  // notice above, and asks the server for nothing
  if (!token()) return;
  fetch("/__borgo/dev/error", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Borgo-Dev": token() },
    body: JSON.stringify({ kind, ...error, route: `GET ${location.pathname}${location.search}` }),
  })
    .then((res) => (res.ok ? res.json() : null))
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

// "reload" for what fast refresh cannot express, "apply" for a refreshable
// change touching what is rendered, "skip" for other pages. decided on the
// whole set: index.tsx and about.tsx in one rebuild while on `/` has to apply
// `entries`: the document loaded scripts of client/, which nothing refreshes
// in place - a change to anything they may import reloads it. On a page
// without them, a file of client/ is none of its business
export function devUpdatePlan(files: string[], currentFile: string | null, entries = false): "reload" | "apply" | "skip" {
  if (!files.length) return "skip";
  if (entries) return "reload";
  files = files.filter((f) => !f.startsWith("client/") && f !== "client.config.ts");
  if (!files.length) return "skip";
  // layouts, the shell, _404/_500 and anything not a module: not refreshable
  if (files.some((f) => !/\.tsx?$/.test(f) || /(^|\/)_(layout|404|500)\.tsx$/.test(f))) {
    return "reload";
  }
  // (2.0) a slot page - a file of a folder (@name)/ of pages/ - is in the entry
  // with its layout, and shown with pages that are not its own file
  if (files.some((f) => f.startsWith("pages/") && f.split("/").slice(1, -1).some(isSlotFolder))) return "reload";
  if (!currentFile) return "reload";
  // a module outside pages/ (a component, a hook) can be under the page on screen
  return files.some((f) => !f.startsWith("pages/") || f === "pages/" + currentFile) ? "apply" : "skip";
}

// what the channel needs of the page that mounted it
export type DevPage = {
  routes: ClientRoute[];
  // the document loaded scripts of client/
  entries: boolean;
  // the route on screen; null until the page has hydrated
  current: () => ClientRoute | null;
  // moves with each navigation: an update a navigation overtook is dropped
  seq: () => number;
  fetchProps: (to: URL) => Promise<Response>;
  show: (route: ClientRoute, module: ClientPageModule, props: Record<string, unknown>) => void;
};

export function attachDevChannel({ routes, entries, current, seq: navSeq, fetchProps, show }: DevPage) {
  // the stamp survives reloads, so a boot's welcome message is applied once
  let lastStamp = Number(sessionStorage.getItem("borgo:devstamp") ?? 0);

  async function applyUpdate(msg: {
    files?: string[];
    file?: string;
    chunks: Record<string, string>;
    stamp: number;
  }) {
    const { chunks } = msg;
    // `file` is what a server older than this runtime sends
    const files = msg.files ?? (msg.file ? [msg.file] : []);
    if (msg.stamp && msg.stamp <= lastStamp) return;
    // a page loaded after the rebuild already runs the new code
    if (msg.stamp && msg.stamp <= performance.timeOrigin) return;
    lastStamp = msg.stamp;
    try {
      sessionStorage.setItem("borgo:devstamp", String(msg.stamp));
    } catch {}
    // reverting an edit restores the previous chunk hash, which the module cache would serve stale
    const bust = msg.stamp ? `?v=${msg.stamp}` : "";
    for (const route of routes) {
      const chunk = chunks[route.file];
      if (chunk) route.load = () => import(chunk + bust);
    }
    const route = current();
    if (!route) return location.reload();
    const plan = devUpdatePlan(files, route.file, entries);
    if (plan === "reload") return location.reload();
    if (plan === "skip") return;
    const chunk = chunks[route.file];
    if (!chunk) return location.reload();
    try {
      const seq = navSeq();
      const fetchFresh = async () => {
        const [module, res] = await Promise.all([
          import(chunk + bust) as Promise<ClientPageModule>,
          fetchProps(new URL(location.href)),
        ]);
        if (!res.ok) throw new Error(`props fetch failed: ${res.status}`);
        return { module, props: asProps((await res.json()).props) };
      };
      // the render service that just rebuilt is told to the front's channel
      // the moment it binds, and may be a moment from answering through
      // the front: a refused fetch here is retried for a few seconds, not
      // taken for a reason to reload (the websocket that reconnected through
      // the render service used to hide that moment)
      let fresh: Awaited<ReturnType<typeof fetchFresh>> | undefined;
      for (let attempt = 0; ; attempt++) {
        try {
          fresh = await fetchFresh();
          break;
        } catch (error) {
          if (attempt >= 12 || lastStamp !== msg.stamp) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      const { module, props } = fresh;
      // a navigation started while this was in flight already owns root
      if (seq !== navSeq()) return;
      // refresh first: families must swap (and hook-signature changes remount)
      // before the new module renders against existing fibers
      (globalThis as { $RefreshRuntime$?: { performReactRefresh: () => void } }).$RefreshRuntime$?.performReactRefresh();
      show(route, module, props);
    } catch {
      // a rapid next edit restarts the server mid-apply and kills these
      // fetches: its welcome message gets a chance to take over first
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      if (lastStamp !== msg.stamp) return;
      location.reload();
    }
  }

  // the go front's event stream: the browser only receives. The stream
  // names a retry, but a stopped dev server is not probed three times a
  // second until the tab closes: the redial backs off, and opens fresh
  let attempts = 0;
  const connect = () => {
  const channel = new EventSource("/__borgo/dev");
  // edits made before the channel is open are lost: tests wait on this flag
  channel.onopen = () => {
    attempts = 0;
    (window as unknown as Record<string, unknown>).__borgoDevConnected = true;
  };
  channel.onerror = () => {
    channel.close();
    setTimeout(connect, Math.min(3_000, 300 * ++attempts));
  };
  channel.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.type === "reload") {
      // a reconnect after our own reload re-delivers the boot's welcome message: applying it would loop
      if (msg.stamp && (msg.stamp <= performance.timeOrigin || msg.stamp <= lastStamp)) return;
      if (msg.stamp) {
        lastStamp = msg.stamp;
        try {
          sessionStorage.setItem("borgo:devstamp", String(msg.stamp));
        } catch {}
      }
      location.reload();
    }
    else if (msg.type === "css") {
      for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
        // the app's own alone: a stylesheet of another origin did not change,
        // and its query may be what it is asked with
        const url = new URL(link.href, location.href);
        if (url.origin !== location.origin) continue;
        url.searchParams.set("t", String(Date.now()));
        link.href = url.href;
      }
    } else if (msg.type === "js") applyUpdate(msg);
  };
  };
  connect();
}
