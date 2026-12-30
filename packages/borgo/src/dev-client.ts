// What a page does under borgo dev and nowhere else: the overlay of an error
// nothing caught, and the go front's channel that says a file has changed.
// mount.ts reaches it behind NODE_ENV, so no production bundle holds it.
import { asProps, type ClientPageModule, type ClientRoute } from "./mount";
import { isSlotFolder } from "./router";

import type { DevGraph } from "./dev-graph";
import { attachDevOverlay, noteRecovered, reportBoundaryError, reportDevError } from "./dev-report";

declare global {
  interface Window {
    // the build the document is of
    __BORGO_BUILD__?: DevGraph;
  }
}

export { attachDevOverlay, noteRecovered, reportBoundaryError, reportDevError };

// "reload" for what fast refresh cannot express, "apply" for a refreshable
// change touching what is rendered, "skip" for other pages. decided on the
// whole set: index.tsx and about.tsx in one rebuild while on `/` has to apply
// `entries`: the document loaded scripts of client/, which nothing refreshes
// in place - a change to anything they may import reloads it. On a page
// without them, a file of client/ is none of its business
// `framed`: the layouts, the slots and the islands of this build can be taken
// again without a page load (dev-graph.ts)
export function devUpdatePlan(files: string[], currentFile: string | null, entries = false, framed = false): "reload" | "apply" | "skip" {
  if (!files.length) return "skip";
  if (entries) return "reload";
  files = files.filter((f) => !f.startsWith("client/") && f !== "client.config.ts");
  if (!files.length) return "skip";
  if (framed && currentFile) {
    // an error page that is not the one on screen is no part of it: _404 comes
    // with the document that shows it, and _500 is never the browser's
    files = files.filter((f) => f !== "pages/_500.tsx" && (f !== "pages/_404.tsx" || currentFile === "_404.tsx"));
    if (!files.length) return "skip";
  }
  // the shell, and anything not a module: not refreshable. Nor, where the
  // frames cannot be taken again, a layout and the error pages
  if (files.some((f) => !/\.tsx?$/.test(f) || (!framed && /(^|\/)_(layout|404|500)\.tsx$/.test(f)))) {
    return "reload";
  }
  // (2.0) a slot page - a file of a folder (@name)/ of pages/ - is in the entry
  // with its layout, and shown with pages that are not its own file
  const frame = (f: string) => f.startsWith("pages/") && (/(^|\/)_layout\.tsx$/.test(f) || f.split("/").slice(1, -1).some(isSlotFolder));
  if (!framed && files.some(frame)) return "reload";
  if (!currentFile) return "reload";
  // a module outside pages/ (a component, a hook) can be under the page on screen
  return files.some((f) => !f.startsWith("pages/") || f === "pages/" + currentFile || frame(f)) ? "apply" : "skip";
}

function swapStyles() {
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
    // the app's own alone: a stylesheet of another origin did not change,
    // and its query may be what it is asked with
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin) continue;
    url.searchParams.set("t", String(Date.now()));
    link.href = url.href;
  }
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
  // the page on screen, as it was last shown
  shown: () => { module: ClientPageModule; props: Record<string, unknown> };
  // puts the frames of a newer build under every route; false when what is on
  // screen cannot take them, and the page is to be loaded
  reframe: (frames: DevFrames) => boolean;
};

// .borgo/dev-frames.ts, by a build of borgo dev
export type DevFrames = {
  frames: Record<string, Pick<ClientRoute, "layouts" | "slots" | "intercepts">>;
  islands: Record<string, unknown>;
};

export function attachDevChannel({ routes, entries, current, seq: navSeq, fetchProps, show, shown, reframe }: DevPage) {
  // the stamp survives reloads, so a boot's welcome message is applied once
  let lastStamp = Number(sessionStorage.getItem("borgo:devstamp") ?? 0);

  // the last build this page was told of, the frames it draws with, and the
  // pages whose new file it has yet to draw: an update a newer one overtook is
  // still owed what it had to bring
  let told = window.__BORGO_BUILD__;
  let drawn = told?.frames;
  const owed = new Set<string>();

  async function applyUpdate(msg: {
    files?: string[];
    file?: string;
    chunks: Record<string, string>;
    stamp: number;
    graph?: DevGraph;
  }) {
    const { chunks, graph } = msg;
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
    const route = current();
    // one that is not counted from the last build told here leaves a change out
    const known = told;
    if (!route || !graph || !known || graph.since !== known.id || graph.entry !== known.entry) return location.reload();
    for (const page of routes) {
      const chunk = chunks[page.file];
      if (!chunk || !graph.moved.includes(page.file)) continue;
      page.load = () => import(chunk + bust);
      owed.add(page.file);
    }
    const plan = devUpdatePlan(files, route.file, entries, graph.frames !== "");
    if (plan === "reload") return location.reload();
    // what the page runs, and not the names of the files, has the last word on
    // what is taken again: a component two pages and a layout share moves the
    // file of each of them
    const framesMoved = graph.frames !== drawn;
    const pageMoved = owed.has(route.file);
    if (graph.css !== known.css) swapStyles();
    told = graph;
    if (plan === "skip" && !framesMoved && !pageMoved) return;
    const chunk = chunks[route.file];
    if (!chunk || (framesMoved && !graph.frames)) return location.reload();
    try {
      const seq = navSeq();
      const fetchFresh = async () => {
        const [module, frames, res] = await Promise.all([
          pageMoved ? (route.load() as Promise<ClientPageModule>) : null,
          framesMoved ? (import(`${graph.frames}&v=${msg.stamp}`) as Promise<DevFrames>) : null,
          fetchProps(new URL(location.href)),
        ]);
        const { module: now, props: held } = shown();
        // the 404 page has no address to ask its props at: one that loaded
        // nothing is drawn again as it is, one with data is loaded
        if (res.status === 404 && route.file === "_404.tsx") {
          void res.body?.cancel().catch(() => {});
          return { module: module ?? now, frames, props: held, whole: Object.keys(held).length > 0 };
        }
        if (!res.ok) throw new Error(`props fetch failed: ${res.status}`);
        const data = await res.json();
        // another page is at this address now, or this one under another policy
        const whole =
          Boolean(data.redirect) || (typeof data.route === "string" && data.route !== route.file) || (typeof data.csp === "string" ? data.csp : "") !== (window.__BORGO_CSP__ ?? "");
        return { module: module ?? now, frames, props: asProps(data.props), whole };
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
      // a newer build is being drawn, with what this one had to bring
      if (lastStamp !== msg.stamp) return;
      const { module, frames, props, whole } = fresh;
      if (whole) return location.reload();
      // the frames are every page's, and the one a navigation is opening is
      // drawn in them: it is not put back in the old ones
      if (frames && !reframe(frames)) return location.reload();
      drawn = graph.frames;
      // refresh first: families must swap (and hook-signature changes remount)
      // before the new module renders against existing fibers
      (globalThis as { $RefreshRuntime$?: { performReactRefresh: () => void } }).$RefreshRuntime$?.performReactRefresh();
      // a navigation started while this was in flight already owns root. It
      // may have asked for its page before the page's new file was known
      if (seq !== navSeq()) {
        if (graph.moved.length) setTimeout(() => location.reload(), 1_000);
        return;
      }
      show(route, module, props);
      owed.delete(route.file);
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
    else if (msg.type === "css") swapStyles();
    else if (msg.type === "js") applyUpdate(msg);
  };
  };
  connect();
}
