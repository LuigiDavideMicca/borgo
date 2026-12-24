// What a page does under borgo dev and nowhere else: the overlay of an error
// nothing caught, and the go front's channel that says a file has changed.
// mount.ts reaches it behind NODE_ENV, so no production bundle holds it.
import { asProps, type ClientPageModule, type ClientRoute } from "./mount";
import { showOverlay } from "./client-overlay";
import { isSlotFolder } from "./router";

export function attachDevOverlay() {
  window.addEventListener("error", (event) => {
    showOverlay("client error", event.error?.stack ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    showOverlay("unhandled rejection", reason?.stack ?? String(reason));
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
  // (2.0) a slot page - a file of a folder @name/ of pages/ - is in the entry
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
