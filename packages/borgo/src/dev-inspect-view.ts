// The page inspector as it is drawn, in the first tab of borgo dev's bar
// (dev-panels.ts): sent to the browser as text, by its own toString, so it
// uses nothing from outside itself. What it shows is written with textContent
// alone - an address, a tag and a file's name are the app's words, and are
// never read as markup.
import type { Inspected } from "./dev-inspect";

export const INSPECTOR_CSS =
  ".page{font-size:12.5px}" +
  ".page h2{font-size:12.5px;font-weight:700;margin:16px 0 4px;color:var(--mark)}" +
  ".page h2:first-child{margin-top:0}" +
  ".page p{margin:0 0 2px}" +
  ".page .file{overflow-wrap:anywhere}" +
  ".page .lead{font-weight:600;font-size:14px;overflow-wrap:anywhere}" +
  ".page .soft{color:var(--soft)}" +
  ".page table{border-collapse:collapse;width:100%}" +
  ".page td,.page th{padding:2px 0 2px 14px;text-align:right;font-weight:400;white-space:nowrap;font-variant-numeric:tabular-nums;vertical-align:top}" +
  ".page th{color:var(--soft)}" +
  ".page td:first-child,.page th:first-child{padding-left:0;text-align:left;white-space:normal;overflow-wrap:anywhere;width:100%}" +
  ".page tr+tr td{border-top:1px solid var(--line)}" +
  ".page .bad{color:var(--bad)}";

export type InspectorView = { refresh: () => Promise<void>; watch: () => void; rest: () => void };

export function inspectorView(root: HTMLElement, token: string, path: string): InspectorView {
  const el = (tag: string, text = "", name = "") => {
    const made = document.createElement(tag);
    if (text) made.textContent = text;
    if (name) made.className = name;
    return made;
  };
  const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(2)} s` : n >= 10 ? `${Math.round(n)} ms` : `${n.toFixed(1)} ms`);
  const size = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)} MB` : n >= 1000 ? `${(n / 1000).toFixed(1)} kB` : `${n} B`);
  const table = (label: string, head: string[], rows: string[][], bad: boolean[] = []) => {
    const made = el("table");
    made.setAttribute("aria-label", label);
    const top = el("tr");
    for (const one of head) {
      const cell = el("th", one);
      cell.setAttribute("scope", "col");
      top.append(cell);
    }
    made.append(top);
    rows.forEach((row, n) => {
      const line = el("tr", "", bad[n] ? "bad" : "");
      for (const one of row) line.append(el("td", one));
      made.append(line);
    });
    return made;
  };

  // what the browser timed itself: the document's own answer, or the last
  // one a navigation asked for at this address
  const answerOf = (by: string): PerformanceResourceTiming | undefined => {
    const document_ = performance.getEntriesByType("navigation")[0] as PerformanceResourceTiming | undefined;
    if (by !== "navigation") return document_;
    const asked = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((one) => {
      const url = new URL(one.name);
      return url.pathname === location.pathname && url.searchParams.get("__borgo") === "props";
    });
    return asked[asked.length - 1];
  };

  const timings = (data: Inspected) => {
    const rows: string[][] = [];
    const names: Record<string, string> = { front: "Go front, all of it", render: "of which the render service", api: "of which api calls" };
    const entry = answerOf(data.render!.by);
    for (const one of entry?.serverTiming ?? []) if (names[one.name]) rows.push([names[one.name]!, ms(one.duration)]);
    if (!rows.length) rows.push(["render service", ms(data.render!.ms)]);
    if (entry && entry.responseEnd > 0) rows.push(["request to last byte, in the browser", ms(entry.responseEnd - entry.requestStart)]);
    return rows;
  };

  const weights = () => {
    const kinds: Record<string, [string, number, number, number]> = {
      page: ["this page", 0, 0, 0],
      script: ["scripts", 0, 0, 0],
      style: ["stylesheets", 0, 0, 0],
      image: ["images", 0, 0, 0],
      font: ["fonts", 0, 0, 0],
      other: ["everything else", 0, 0, 0],
    };
    const add = (kind: string, one: PerformanceResourceTiming) => {
      const row = kinds[kind]!;
      row[1]++;
      row[2] += one.transferSize;
      row[3] += one.decodedBodySize;
    };
    const document_ = performance.getEntriesByType("navigation")[0] as PerformanceResourceTiming | undefined;
    if (document_) add("page", document_);
    for (const one of performance.getEntriesByType("resource") as PerformanceResourceTiming[]) {
      const url = new URL(one.name);
      // borgo dev's own, which no build sends
      if (url.pathname.startsWith("/__borgo/dev")) continue;
      const end = url.pathname.slice(url.pathname.lastIndexOf(".") + 1).toLowerCase();
      add(/^m?js$/.test(end) ? "script" : end === "css" ? "style" : /^(woff2?|ttf|otf)$/.test(end) ? "font" : one.initiatorType === "img" || /^(png|jpe?g|webp|avif|gif|svg|ico)$/.test(end) ? "image" : "other", one);
    }
    return Object.values(kinds)
      .filter((row) => row[1])
      .map(([name, files, sent, whole]) => [name, String(files), size(sent), size(whole)]);
  };

  const cacheLines = (cache: NonNullable<Inspected["cache"]>): string[] => {
    if (!cache.kept) return ["Not cached", `${cache.why.charAt(0).toUpperCase()}${cache.why.slice(1)}.`];
    const lines = [cache.seconds === "manual" ? "Cached until it is revalidated" : `Cached for ${cache.seconds} s, then rendered again behind the copy`];
    lines.push(cache.tags.length ? `Tags: ${cache.tags.join(", ")}` : "No tags: only its address revalidates it.");
    if (cache.languages) lines.push(`One copy per language: ${cache.languages.join(", ")}`);
    if (cache.query) lines.push(cache.query.length ? `One copy per value of: ${cache.query.join(", ")}` : "The query is not read: one copy for all.");
    return lines;
  };

  let shown = "";
  const draw = (data: Inspected) => {
    const parts: Node[] = [];
    const section = (title: string, ...nodes: Node[]) => parts.push(el("h2", title), ...nodes);
    if (!data.route) {
      parts.push(el("p", "Not inspected yet", "lead"), el("p", "Nothing was rendered at this address since borgo dev last started the render service. Reload the page to inspect it.", "soft"));
    } else {
      const { render, cache, api = [], more = 0 } = data;
      section("Route", el("p", data.route.pattern, "lead"), el("p", `pages/${data.route.file}`, "file"));
      if (data.route.layouts.length) parts.push(el("p", `in ${data.route.layouts.map((file) => (file.startsWith("pages/") ? file : `pages/${file}`)).join(", ")}`, "soft file"));
      const browser =
        render!.hydrate === "none"
          ? render!.boundaries
            ? "no script for the page; its client components run in the browser"
            : "no script for the page; islands, if it has any, run in the browser"
          : render!.hydrate === "visible"
            ? "hydrated when it is first seen"
            : "hydrated in the browser";
      section("Render", el("p", `${render!.by === "navigation" ? "Data for a navigation" : "On the server, for this request"}, status ${render!.status}`), el("p", browser.charAt(0).toUpperCase() + browser.slice(1), "soft"));
      const [first, ...rest] = cacheLines(cache!);
      section("Cache, in a build", el("p", first), ...rest.map((line) => el("p", line, "soft")), el("p", "borgo dev keeps no copy.", "soft"));
      section("Time", table("Time", ["part", "took"], timings(data)));
      if (api.length) {
        section(
          `Calls of the render (${api.length + more})`,
          table(
            "Calls of the render",
            ["call", "status", "took"],
            api.map((call) => [`${call.method} ${call.origin ?? ""}${call.path}${call.query.length ? ` ?${call.query.join(" &")}` : ""}`, call.status === null ? "none" : String(call.status), ms(call.ms)]),
            api.map((call) => call.status === null || call.status >= 400),
          ),
        );
        if (more) parts.push(el("p", `and ${more} more`, "soft"));
      } else section("Calls of the render", el("p", "None", "soft"));
      section("Sent since this tab was loaded", table("Bytes sent", ["kind", "files", "sent", "size"], weights()), el("p", "A dev bundle is not minified: borgo build prints what a visitor gets.", "soft"));
    }
    root.replaceChildren(...parts);
  };

  const refresh = async () => {
    let data: Inspected | null = null;
    let refused = false;
    try {
      const res = await fetch(`${path}?path=${encodeURIComponent(location.pathname + location.search)}`, { headers: { "X-Borgo-Dev": token }, cache: "no-store" });
      refused = res.status === 403;
      if (res.ok) data = (await res.json()) as Inspected;
    } catch {}
    if (refused) {
      // what was drawn is no longer kept up to date, and would look as if it were
      if (shown !== "refused") root.replaceChildren(el("p", "borgo dev refused this page.", "lead"), el("p", "It is a page of an earlier session, or was not opened at a loopback address. The first is loaded again by itself; if this one stays, reload it.", "soft"));
      shown = "refused";
      return;
    }
    if (!data) {
      if (!shown) root.replaceChildren(el("p", "The render service is not answering. It will be read again in a moment.", "soft"));
      return;
    }
    // what is drawn again only when it says something else: a selection and
    // the place it was scrolled to stay
    const now = JSON.stringify([data, weights()]);
    if (now === shown) return;
    shown = now;
    draw(data);
  };

  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    refresh,
    // while it is open: a navigation and an edit are seen within a second
    watch() {
      void refresh();
      timer ??= setInterval(() => void (document.hidden || refresh()), 1000);
    },
    rest() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}
