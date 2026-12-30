// The second drawing of borgo dev --intarsio: when a page has been sent, react-dom draws it once more, for two things
// that only it can say - its own warnings (a missing key, `class`, a NaN in a style) - and whether the page is the one
// Intarsio draws. Neither drawing is made here. This is the server's half: it writes down what the page was drawn
// from, and hands it, when the page has left, to a process of its own that serves nobody (drawing-process.ts) and
// draws the page both ways. So nothing of a drawing that is thrown away can meet a visitor's page: not a promise, not
// a batch, not a variable of a module, not the thread.
//
// What the server does for it, and nothing else:
//   - a page's own calls are noted as it reads their answers. The Response is the platform's own, given on at once: a
//     page that touches its body as a stream, or does not read it to its end, has no second drawing;
//   - a call is a page's where the page is known (RequestStore.here()). Where it is not, it is nobody's: not noted;
//   - a page waits for nothing here. What waits is a few pages of a few megabytes, and the newest go first;
//   - a process that hangs, ends or grows is stopped and another is begun when there is a page for it. One page may
//     cost two, and is then left alone until the next save.
import { join } from "node:path";
import { constants, setPriority } from "node:os";

import { wireOverlay } from "./client-overlay";
import { agentText, devCaller, devToken, recordError, sameSecret, type DevError } from "./dev-errors";
import { callName, callOf, pack, staysHere, type Answered, type Drawing, type HandedPage, type Said } from "./drawing-handover";
import { drawingCommand } from "./drawing-seal";
import type { PermissionAnswer, PermissionScope } from "./permission-scope";
import { RequestStore } from "./request-store";
import { engineWords, INTARSIO_FLAG } from "./ssr-string/switches";
import { c, g } from "./colors";

export type Drawn = ReadableStream<Uint8Array> & { allReady?: Promise<unknown>; own?: () => boolean };
export type SecondPage = Pick<HandedPage, "file" | "at" | "params" | "status" | "extra"> & {
  req: Request;
  hydrated: boolean;
  // the scope of the request that asked for it, once it has one: asks()
  scope?: () => PermissionScope | undefined;
  // the page drawn whole, by each of the two, as one text: for the process that draws, and never called here
  ours: () => Promise<string>;
  react: (signal?: AbortSignal) => Promise<string>;
};
type Loads = (req: Request, ...rest: any[]) => Promise<unknown>;

// what server.ts asks of either half
export type SecondDrawings = {
  /** The page as Intarsio draws it, watched: the second drawing follows it. */
  page(page: SecondPage, draw: () => Promise<Drawn>): Promise<Drawn>;
  /** A request's questions of permission: the second drawing is given the answers the first had. */
  asks(scope: PermissionScope): PermissionScope;
  /** ...and what its loaders gave. */
  loads<T extends Loads>(load: T): T;
  /** Whether what is drawn here is thrown away: nothing is kept, and nothing looked at twice. */
  thrownAway: boolean;
};
export type PageDrawings = SecondDrawings & {
  /** What was found of the page last drawn for an address, once it is known. */
  found<T>(address: string, host?: string | null): Promise<T | null>;
  close(): void;
};
export type SecondOptions = {
  // a process that draws; `heard` is told what it says, and null when it is over
  begin: (heard: (said: Said | null) => void) => { draw: (page: Uint8Array) => void; stop: () => void };
  // a difference that was not said yet; what it gives is what `found` tells
  differs: (page: SecondPage, difference: NonNullable<Drawing["difference"]>) => unknown;
  warns: (warning: Drawing["warnings"][number]) => void;
  // why a page, or the app where there is none, has no second drawing
  without?: (why: string, file?: string) => void;
  // how long it may take: to load the app, and to draw a page
  loads?: number;
  limit?: number;
  // how much is handed over of one page, and how much waits, in bytes; and how many pages
  most?: number;
  waiting?: number;
  pages?: number;
  // how much more memory than after its first page the process may come to hold
  grows?: number;
};

type Noted = { calls: Map<string, (Answered | null)[]>; refused: string | null; room: number; over: boolean };

const keyed = (host: string | null | undefined, address: string) => `${host ?? ""} ${address}`;
export const addressOf = (req: Request) => {
  const url = new URL(req.url);
  return url.pathname + url.search;
};

export function secondDrawings(options: SecondOptions): PageDrawings {
  const { loads = 20_000, limit = 6_000, most = 4 << 20, waiting = 8 << 20, pages: many = 4, grows = 400 << 20 } = options;
  const marks = new RequestStore<Noted | undefined>();

  // an answer as the page has it: the platform's own, whose readers note what they gave
  const noted = (res: Response, of: Noted, tell: (answer: Answered | null) => void): Response => {
    const refuse = (why: string) => void (of.refused ??= why);
    const heard = (body: string | Uint8Array | null) => {
      if (of.over || of.refused) return;
      if (body && (of.room -= body.length * (typeof body === "string" ? 2 : 1)) < 0) return refuse("its answers are more than is handed over");
      tell({ status: res.status, statusText: res.statusText, headers: [...res.headers], url: res.url, redirected: res.redirected, body: typeof body === "string" || !body ? body : new Uint8Array(body) });
    };
    heard(null);
    const own = (name: string, value: unknown) => Object.defineProperty(res, name, { value, configurable: true, writable: true });
    const reading = <T>(read: Promise<T>, body: (given: T) => string | Uint8Array): Promise<T> => {
      // (until it is read to its end it is an answer nobody can give again)
      tell(null);
      const given = read.then((all) => (heard(body(all)), all));
      given.catch(() => refuse("it did not read an answer to its end"));
      return given;
    };
    const real = Response.prototype;
    own("text", () => reading(real.text.call(res), (all) => all));
    // (what is noted is the text: the value is the page's, which may change it)
    own("json", () => reading(real.text.call(res), (all) => all).then((all) => new Response(all).json()));
    own("arrayBuffer", () => reading(real.arrayBuffer.call(res), (all) => new Uint8Array(all)));
    own("bytes", () => reading(real.bytes.call(res), (all) => all));
    for (const name of ["blob", "formData"] as const) own(name, () => (refuse(`it reads an answer with ${name}()`), (real[name] as () => unknown).call(res)));
    own("clone", () => noted(real.clone.call(res) as Response, of, tell));
    const { get } = Object.getOwnPropertyDescriptor(real, "body")!;
    Object.defineProperty(res, "body", { configurable: true, get: () => (refuse("it reads an answer as a stream, or lets go of it"), get!.call(res)) });
    return res;
  };

  const send = globalThis.fetch;
  const fetches = ((input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const of = marks.here();
    if (!of || of.over || of.refused) return send(input, init);
    let key: string | null;
    try {
      // (headers that can be read once are read here, and sent as they were read)
      const headers = init?.headers as Iterable<[string, string]> | undefined;
      if (headers && typeof (headers as { next?: unknown }).next === "function") init = { ...init, headers: [...headers] };
      key = callOf(input, init);
    } catch {
      // (what is wrong with it is the platform's to say, as it says it)
      return (of.refused = "it asks for something that cannot be read"), send(input, init);
    }
    if (key === null) return (of.refused = `it sends a body that is no text (${callName(input, init)})`), send(input, init);
    // (what is asked twice may be answered in another order than it was asked)
    const answers = of.calls.get(key) ?? [];
    if (!answers.length) of.calls.set(key, answers);
    const n = answers.push(null) - 1;
    of.room -= key.length * 2;
    return send(input, init).then(
      (res) => noted(res, of, (answer) => (answers[n] = answer)),
      (error) => {
        answers[n] = { name: String(error?.name), message: String(error?.message ?? error) };
        throw error;
      },
    );
  }) as typeof fetch;
  Object.assign(fetches, send);
  globalThis.fetch = fetches;

  const loaded = new WeakMap<Request, unknown>();
  const questions = new WeakMap<PermissionScope, Map<string, PermissionAnswer | null>>();
  const pages = new Map<string, { told: Promise<unknown>; tell: (found: unknown) => void }>();
  // by the page: what was said of it, and how many processes it has cost
  const said = new Map<string, string[]>();
  const cost = new Map<string, number>();
  const told = new Set<string>();
  let queue: { page: SecondPage; bytes: Uint8Array; tell: (found: unknown) => void }[] = [];
  type Running = { process: ReturnType<SecondOptions["begin"]>; ready: boolean; first?: number };
  let running: Running | null = null;
  let drawing: (typeof queue)[number] | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let off = false;

  const without = (why: string, file?: string) => {
    const one = `${file}\n${file ? "" : why}`;
    if (told.has(one) || told.size > 2_048) return;
    told.add(one);
    options.without?.(why, file);
  };
  const within = (ms: number, why: string) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => lost(why), ms);
    timer.unref?.();
  };
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const was = running;
    running = null;
    was?.process.stop();
  };
  // the page it was at did not come to its end: the process goes, with everything it was given
  const lost = (why: string) => {
    const [at, loading] = [drawing, running && !running.ready];
    stop();
    drawing = null;
    if (loading) return end(why);
    if (at) {
      const n = (cost.get(at.page.file) ?? 0) + 1;
      cost.set(at.page.file, n);
      if (n > 1) without(why, at.page.file);
      at.tell(null);
    }
    next();
  };
  // there will be none until the server starts again
  const end = (why: string) => {
    off = true;
    without(why);
    for (const one of [drawing, ...queue]) one?.tell(null);
    drawing = null;
    queue = [];
  };
  const next = () => {
    if (drawing || !queue.length) return;
    if (!running) {
      // (a full disk, a file somebody holds: this server answers pages, and goes on)
      let mine: Running | null = null;
      try {
        mine = { ready: false, process: options.begin((word) => void (mine && running === mine && hear(word))) };
      } catch (error) {
        return end(`its process could not be started (${(error as { code?: string })?.code ?? "an error"})`);
      }
      running = mine;
      return within(loads, "the app was not loaded in time");
    }
    if (!running.ready) return;
    drawing = queue.pop()!;
    within(limit, "it takes too long");
    try {
      running.process.draw(drawing.bytes);
    } catch {
      // (it has ended, and is about to say so)
    }
  };
  const hear = (word: Said | null) => {
    if (word === null) return lost("its process ended");
    if ("off" in word) return stop(), end(word.off);
    if ("ended" in word) return lost(word.ended);
    if ("ready" in word) {
      running!.ready = true;
      if (timer) clearTimeout(timer);
      timer = null;
    } else if (drawing) {
      const { page, tell } = drawing;
      drawing = null;
      if (timer) clearTimeout(timer);
      timer = null;
      const { warnings, difference, memory } = word.drawn;
      for (const one of warnings) {
        const key = `${one.text}\n${one.place}`;
        if (told.has(key)) continue;
        if (told.size < 2_048) told.add(key);
        options.warns(one);
      }
      const places = said.get(page.file) ?? [];
      const fresh = difference && !places.includes(difference.at);
      if (fresh) said.set(page.file, [...places, difference.at]);
      tell(fresh ? options.differs(page, difference) : null);
      running!.first ??= memory;
      if (memory > running!.first + grows) stop();
    }
    next();
  };

  // what the page was drawn from, or why it stays here
  const handed = (page: SecondPage, of: Noted): Uint8Array | string => {
    const asked = page.scope && questions.get(page.scope()!);
    const answers = [...of.calls.values()].flat();
    if (of.refused) return of.refused;
    if (answers.includes(null) || (asked && [...asked.values()].includes(null))) return "it did not wait for something it asked for";
    const given = { loaded: loaded.get(page.req) ?? {}, extra: page.extra, params: page.params };
    const stays = staysHere(given, of.room);
    if (stays) return `what it is given cannot be handed over: ${stays}`;
    return pack({
      ...given,
      file: page.file,
      at: page.at,
      status: page.status,
      request: { url: page.req.url, method: page.req.method, headers: [...page.req.headers] },
      calls: of.calls as HandedPage["calls"],
      asked: (asked ?? new Map()) as HandedPage["asked"],
      said: said.get(page.file) ?? [],
    });
  };
  const follow = (page: SecondPage, of: Noted, tell: (found: unknown) => void) => {
    if (off || (cost.get(page.file) ?? 0) > 1) return tell(null);
    let bytes: Uint8Array | string;
    try {
      bytes = handed(page, of);
    } catch (error) {
      bytes = `what it is given cannot be handed over (${error instanceof Error ? error.name : "an error"})`;
    }
    if (typeof bytes !== "string" && bytes.byteLength > most) bytes = "more than is handed over";
    if (typeof bytes === "string") return without(bytes, page.file), tell(null);
    queue.push({ page, bytes, tell });
    while (queue.length > many || queue.reduce((sum, one) => sum + one.bytes.byteLength, 0) > waiting) queue.shift()!.tell(null);
    next();
  };

  return {
    thrownAway: false,
    async page(page, draw) {
      const of: Noted = { calls: new Map(), refused: null, room: most, over: false };
      const stream = await marks.run(of, draw);
      // (drawn by react-dom already: it has said what it had to)
      if (!stream.own) return (of.over = true), stream;
      let tell!: (found: unknown) => void;
      const told = new Promise<unknown>((resolve) => (tell = resolve));
      const key = keyed(page.req.headers.get("host"), addressOf(page.req));
      pages.get(key)?.tell(null);
      pages.delete(key);
      pages.set(key, { told, tell });
      if (pages.size > 32) {
        const [oldest] = pages.keys();
        pages.get(oldest!)!.tell(null);
        pages.delete(oldest!);
      }
      const watched = async function* () {
        let whole = false;
        try {
          yield* stream as unknown as AsyncIterable<Uint8Array>;
          whole = stream.own!();
        } finally {
          of.over = true;
          if (!whole) tell(null);
        }
        // (once the page has left)
        if (whole) setTimeout(follow, 0, page, of, tell);
      };
      return Object.assign(watched(), { allReady: stream.allReady }) as unknown as Drawn;
    },
    asks(scope) {
      const answers = new Map<string, PermissionAnswer | null>();
      const mine: PermissionScope = {
        ...scope,
        ask(action, resources) {
          // (asked where it was asked, as without this: whose turn it is may be another page's)
          const answer = scope.ask(action, resources);
          let key: string;
          try {
            key = JSON.stringify([action, resources]);
          } catch {
            return answer;
          }
          if (!answers.has(key) && answers.size < 1_024) answers.set(key, null);
          answer.then((said) => answers.has(key) && answers.set(key, said), () => {});
          return answer;
        },
      };
      questions.set(mine, answers);
      return mine;
    },
    loads: (<T extends Loads>(load: T) => async (req: Request, ...rest: unknown[]) => {
      const given = await load(req, ...rest);
      loaded.set(req, given);
      return given;
    }) as never,
    found: async (address, host) => (await pages.get(keyed(host, address))?.told) as never ?? null,
    close() {
      if (globalThis.fetch === fetches) globalThis.fetch = send;
      off = true;
      stop();
      queue = [];
    },
  };
}

export const COMPARE_PATH = "/__borgo/dev/compare.json";

// The process, and how what it finds is said: one line of the terminal for each place of each page, and the record
// the overlay shows, which is also at /__borgo/dev/errors.json
export function devDrawings(boot: number, notes: boolean, root = process.cwd()): PageDrawings {
  return secondDrawings({
    begin: (heard) => {
      const { cmd, env, read } = drawingCommand(root, join(import.meta.dir, "drawing-process.ts"), [JSON.stringify({ words: engineWords(), boot })]);
      const child = Bun.spawn(cmd, {
        windowsHide: true,
        cwd: root,
        env: { ...env, BORGO_PARENT_PID: String(process.pid) },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        serialization: "advanced",
        ipc: (word) => {
          if ("ready" in (word as Said)) read();
          heard(word as Said);
        },
        onExit: () => heard(null),
      });
      child.unref();
      try {
        // (a page somebody waits for goes before it)
        setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {}
      return { draw: (page) => void child.send(page), stop: () => child.kill("SIGKILL") };
    },
    warns: ({ name, text, place }) => {
      console[name](clean(text));
      if (place) console[name](`    at ${clean(place)}`);
    },
    without: (why, file) => {
      if (notes) console.log(`  ${c.dim(`${g.dot} ${line(`${file ?? "the app"} is not drawn a second time by react-dom, so its warnings are not said: ${why}`)}`)}`);
    },
    differs: ({ file, req }, { at, ours, react }) => {
      const instead = process.argv.includes(INTARSIO_FLAG) ? `borgo dev without ${INTARSIO_FLAG} and with BORGO_SSR=react` : "BORGO_SSR=react";
      const error = new Error(line(`${file}: Intarsio does not draw ${at} as react-dom does. This is a fault of borgo's and not of the page: please report it. Until then, ${instead} has react-dom draw the app's pages. [BORGO_E4220]`));
      error.stack = "";
      console.error(`  ${c.red(g.err)} ${error.message}\n      + Intarsio   ${line(ours)}\n      - react-dom  ${line(react)}`);
      return recordError(error, { kind: "difference", route: `GET ${addressOf(req)}`, diff: [`  in ${line(at)}`, `+ ${line(ours)}`, `- ${line(react)}`] }, root);
    },
  });
}
// (what a page holds is a visitor's as well: no control character reaches the terminal)
const clean = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, "?");
const line = (text: string) => clean(text).replace(/[\t\n]/g, "?");

// GET /__borgo/dev/compare.json?page=<path and query>: asked once by each page of the developer's, and answered when
// its second drawing is over: 204, or what is different. For whom the other dev tools are (dev-errors.ts), with the
// token of the session's pages
export async function compareAnswer(req: Request, url: URL, second: Pick<PageDrawings, "found">, options: { behindFront?: boolean; token?: string; patience?: number } = {}): Promise<Response | null> {
  if (url.pathname !== COMPARE_PATH) return null;
  const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (!devCaller(req, options.behindFront === true)) return Response.json({ error: "the dev tools answer this machine only, by a loopback name, from the app's own pages - and through no proxy" }, { status: 403, headers });
  if (req.method !== "GET") return Response.json({ error: "GET" }, { status: 405, headers });
  if (!sameSecret(req.headers.get("x-borgo-dev"), options.token ?? devToken)) return Response.json({ error: "what was compared is told to a page of the running dev session: its token in the X-Borgo-Dev header" }, { status: 403, headers });
  let wait: ReturnType<typeof setTimeout> | undefined;
  const found = await Promise.race([second.found<DevError>(url.searchParams.get("page") ?? "", req.headers.get("host")), new Promise<null>((resolve) => (wait = setTimeout(() => resolve(null), options.patience ?? 8_000)))]);
  clearTimeout(wait);
  if (!found) return new Response(null, { status: 204, headers });
  const { overlayPanel } = await import("./overlay");
  return Response.json({ html: overlayPanel(found), text: agentText(found) }, { headers });
}

// Runs in the browser, written out as text: nothing outside of it is there
async function showOnPage(wire: typeof wireOverlay, path: string): Promise<void> {
  const token = (window as { __BORGO_DEV__?: unknown }).__BORGO_DEV__;
  if (typeof token !== "string") return;
  const answer = await fetch(`${path}?page=${encodeURIComponent(location.pathname + location.search)}`, { headers: { "X-Borgo-Dev": token } }).catch(() => null);
  if (answer?.status !== 200 || document.getElementById("borgo-overlay")) return;
  const { html, text, once } = (await answer.json()) as { html: string; text: string; once?: string };
  // (what is said once in a tab: it is there again at every load, and the page works)
  try {
    if (once && sessionStorage.getItem("borgo:said") === once) return;
    if (once) sessionStorage.setItem("borgo:said", once);
  } catch {}
  const host = document.createElement("div");
  host.id = "borgo-overlay";
  host.style.cssText = "position:fixed;inset:0;z-index:99999;overflow:auto;background:#221b16";
  // (a root of its own, and its style by a sheet made here: a policy of nonces has nothing to say about either)
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = html;
  const style = root.querySelector("style")!;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(style.textContent ?? "");
  style.remove();
  root.adoptedStyleSheets = [sheet];
  document.documentElement.append(host);
  wire(root, token, text, () => host.remove());
}
export const panelClient = (path: string) => `(${showOnPage.toString()})(${wireOverlay.toString()}, ${JSON.stringify(path)});\n`;
export const COMPARE_CLIENT = panelClient(COMPARE_PATH);
