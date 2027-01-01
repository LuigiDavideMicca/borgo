// What borgo does in the browser with no React: the calls behind the hooks.
// index.ts hands them on under the same names, and "borgo-framework/client"
// (client.ts) is made of them, for a custom element, a script of client/, a
// component of another framework. Nothing here may import React, and a test
// bundles the entry with React unresolvable to hold that.
import { CSRF_COOKIE, clientNavigator, unsafeMethod } from "./internal";
import { CHANGED } from "./changed";
import { announceTheme, lookOfChoice, paintLook, readChoice, themeCookie, type ThemeChoice } from "./theme";
import type { PublishArgs, TopicEventName, TopicEvents } from "./index";

// the go process relays {topic, event, data} between subscribers of a topic;
// go pushes into the same topics via borgo.Push. "__count" is built in.
export type Channel<T extends string = string> = {
  publish(...args: PublishArgs<T>): void;
  close(): void;
};

// how many publishes wait for a socket that is not open; past it the oldest go
const MAX_QUEUED = 100;

// onRefused fires once, for the one verdict that will not change; the channel is over.
// onOpen fires every time the socket joins the topic: the first time, and again
// after each redial, with reconnected true - whatever was published in between
// was not received, and this is where a page asks for what it missed
//
// shared puts the subscription on one socket with the page's other shared ones,
// instead of a socket of its own. Asked for and not the default, because it
// shows: the page counts once in a topic's "__count" however many components
// hold it, and the socket is dialled after the code that is running
//
// resume asks the relay for what was missed. On a topic the app keeps
// (borgo.Keep) every event has a number: the subscription remembers the last
// one it read, says it when it dials again, and is sent the events after it,
// in order, before anything new - or none of them. onOpen's recovered says
// which: true, and every event since the last one read comes next - onOpen
// is called with the relay's first word on the socket, the events that were
// missed follow it and the new ones follow those, all through the same
// handler, which is told nothing of which is which; false - too long ago, the
// server restarted, a topic nothing keeps, the first open - and the page asks
// for the state, as without resume. Between two onOpens no event comes twice
// and none is skipped
export type SubscribeOptions = {
  onRefused?: (reason: string) => void;
  onOpen?: (info: { reconnected: boolean; recovered: boolean }) => void;
  shared?: boolean;
  resume?: boolean;
};

// wsJoinedEvent in ws_keep.go: the relay's first word on a topic to a socket
// that asked to resume - where the topic stands, the token to come back with,
// and whether what was missed follows. Never an event of the page.
//
// The relay's word is the one that carries "relay": 1 beside its name. The
// name is not enough: a relay of 1.x relays an event called "__joined" like
// any other, and in a fleet half upgraded a member that published one told
// a subscription it had recovered. Whatever a browser publishes is written
// again by the relay from its topic, event and data, by 1.x and 2.0 alike,
// so nothing published carries the mark; a word without it is dropped
export const JOINED = "__joined";

// the longest token that is given back to the relay: with the number before
// it, resumeEntryMost in ws_keep.go, pinned by subscribe-resume.test.ts
const MAX_RESUME_TOKEN = 111;

// where a subscription stands in a topic's history: the last number it read,
// of which history, and the relay's token for it. Held in memory, for the
// page's life: a token is the relay's word to this session and is written
// nowhere
export type Position = { epoch: string; seq: number; token: string };

// readJoined is the relay's word as far as it can be believed: a position
// only when every part is what the relay writes - the token goes into an
// address as it is, so it is letters, digits, ".", "-" and "_" or it is not
// kept - and recovered only as the relay says it
export function readJoined(data: unknown): { position: Position | null; recovered: boolean } {
  const word = (data ?? {}) as { epoch?: unknown; seq?: unknown; resume?: unknown; recovered?: unknown };
  const position =
    typeof word.epoch === "string" &&
    /^[\w-]{1,64}$/.test(word.epoch) &&
    Number.isSafeInteger(word.seq) &&
    (word.seq as number) >= 0 &&
    typeof word.resume === "string" &&
    word.resume.length <= MAX_RESUME_TOKEN &&
    /^[\w.-]+$/.test(word.resume)
      ? { epoch: word.epoch, seq: word.seq as number, token: word.resume }
      : null;
  return { position, recovered: position !== null && word.recovered === true };
}

// what a handshake says of one topic: "0" asks with no position
export const resumeEntry = (position: Position | null | undefined) => (position ? `${position.seq}.${position.token}` : "0");

// wsCloseOriginRefused in websocket.go, pinned by subscribe.test.ts. The one
// close that may be treated as final: the only refusal whose code and reason
// reach the client intact - a 400 arrives as 1002/1006, same as a server down
const CLOSE_ORIGIN_REFUSED = 4403;

// wsMaxTopicLength in websocket.go, copied not imported (the relay is go's);
// subscribe.test.ts pins the pair
const MAX_TOPIC_LENGTH = 128;

// second overload: tsc rejects a single-parameter callback against a rest
// signature made of a tuple union
export function subscribe<T extends string>(
  topic: T,
  onEvent: (...args: TopicEvents<T>) => void,
  options?: SubscribeOptions,
): Channel<T>;
export function subscribe<T extends string>(
  topic: T,
  onEvent: (event: TopicEventName<T>) => void,
  options?: SubscribeOptions,
): Channel<T>;
export function subscribe(
  topic: string,
  onEvent: (...args: any[]) => void,
  options: SubscribeOptions = {},
): Channel {
  // refused before the first dial: the relay's refusal reaches the browser as a
  // bare "connection closed" (a 400 is indistinguishable from a server down),
  // and onclose would redial it forever. Not imported from util.ts, which is
  // server-only. The redial itself stays: it cannot tell a permanent refusal
  // from a restart, and stopping on the wrong guess is worse than retrying.
  // (whole under dev, where a topic that cannot be is written; a production bundle says which of the four it is)
  const brief = globalThis.__BORGO_BROWSER__ === true;
  const unusable = topic.includes(",")
    ? brief
      ? 'contains ","'
      : `contains "," which separates topics on the wire (/ws?topics=a,b), so it would subscribe to the parts and receive none of them - rename the topic`
    : !topic.trim()
      ? brief
        ? "is empty"
        : "is empty, so there is nothing to subscribe to - name the topic"
      : topic !== topic.trim()
        ? brief
          ? "is padded with whitespace"
          : `is padded with whitespace the relay strips, so it would subscribe as ${JSON.stringify(topic.trim())} and receive nothing under this name - trim it`
        : topic.length > MAX_TOPIC_LENGTH
          ? brief
            ? `is over ${MAX_TOPIC_LENGTH} characters`
            : `is ${topic.length} characters, over the ${MAX_TOPIC_LENGTH} the relay accepts, so the handshake would be refused and redialled forever - shorten the name`
          : "";
  if (unusable) throw new Error(`subscribe: topic ${JSON.stringify(topic)} ${unusable}`);
  // an option the build found in no source of the app: dropped, the page would lose events without a word
  if (globalThis.__BORGO_RESUME__ === false && options.resume) throw new Error("subscribe: resume must be written in the app");
  if (options.shared) return shared ? shared.joinShared(topic, onEvent, options) : joinWhenLoaded(topic, onEvent, options);

  let ws: WebSocket | null = null;
  let closed = false;
  let attempts = 0;
  let opened = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const queue: string[] = [];
  // with resume: where this subscription stands, and whether the relay's
  // word on the socket just opened is still awaited
  const resume = globalThis.__BORGO_RESUME__ !== false && options.resume === true;
  let position: Position | null = null;
  let awaiting = false;
  let again: () => void;

  const said = (recovered: boolean) => {
    const reconnected = opened;
    opened = true;
    options.onOpen?.({ reconnected, recovered });
  };
  // between half the step and the whole of it: a server that restarts
  // drops every socket at one instant, and clients that all wait exactly
  // one second come back as one wave, and again at two, and at four
  const later = () => {
    const step = Math.min(30_000, 1_000 * 2 ** attempts++);
    retry = setTimeout(connect, Math.round(step * (0.5 + Math.random() / 2)));
  };

  const connect = () => {
    // a close() racing the reconnect timer must win, or onEvent outlives the channel
    if (closed) return;
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(
      `${scheme}://${location.host}/ws?topics=${encodeURIComponent(topic)}${globalThis.__BORGO_RESUME__ !== false && resume ? `&resume=${resumeEntry(position)}` : ""}`,
    );
    ws = socket;
    socket.onopen = () => {
      attempts = 0;
      for (const pending of queue.splice(0)) socket.send(pending);
      // a subscription that resumes is open when the relay has said where
      // the topic stands: what follows the word is what was missed
      if (globalThis.__BORGO_RESUME__ !== false && resume) awaiting = true;
      else said(false);
    };
    socket.onmessage = (event) => {
      // a channel that was closed, or a socket given up for a gap, may still
      // be heard from
      if (closed || (globalThis.__BORGO_RESUME__ !== false && ws !== socket)) return;
      // only the frame is guarded: an exception in the page's own handler is
      // the page's bug, and swallowing it here hid it from the console
      let msg: { topic?: unknown; event?: unknown; relay?: unknown; seq?: unknown; data?: unknown };
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || msg.topic !== topic) return;
      if (globalThis.__BORGO_RESUME__ !== false && resume) {
        if (msg.event === JOINED) {
          // somebody's publish, relayed by a server of a release before
          if (msg.relay !== 1) return;
          const word = readJoined(msg.data);
          if (!awaiting) {
            // a word after the first. The topic had no history when this
            // socket joined, and its first event has just made one; or the
            // token held is half spent, and this is another for the same place
            if (word.recovered || !word.position) return;
            if (!position) position = word.position;
            else if (word.position.epoch === position.epoch && word.position.seq === position.seq) position.token = word.position.token;
            return;
          }
          awaiting = false;
          // recovered is of the history the position was of, or of none
          const recovered = word.recovered && position !== null && word.position!.epoch === position.epoch;
          position = recovered ? { ...position!, token: word.position!.token } : word.position;
          return said(recovered);
        }
        if (awaiting) {
          // a server that says no word: a release before this one
          awaiting = false;
          position = null;
          said(false);
        }
        if (position && typeof msg.seq === "number") {
          // read already: sent again by a replay
          if (msg.seq <= position.seq) return;
          if (msg.seq > position.seq + 1) {
            // a number was skipped. The socket is given up and dialled again
            // with the position, which is answered whole or not at all
            ws = null;
            socket.close();
            return later();
          }
          position.seq = msg.seq;
        }
      }
      onEvent(msg.event, msg.data);
    };
    socket.onclose = (event) => {
      if (closed || (globalThis.__BORGO_RESUME__ !== false && ws !== socket)) return;
      // reported once; a page with no handler still sees it
      if (event.code === CLOSE_ORIGIN_REFUSED) {
        closed = true;
        if (globalThis.__BORGO_RESUME__ !== false) live.delete(again);
        const reason = event.reason || "the relay refused this page's origin";
        if (options.onRefused) options.onRefused(reason);
        else console.error(`subscribe(${JSON.stringify(topic)}): ${reason}`);
        return;
      }
      later();
    };
  };
  connect();
  // resubscribe(): where it stood was said to the reader before
  if (globalThis.__BORGO_RESUME__ !== false) {
    again = () => {
      position = null;
      awaiting = false;
      attempts = 0;
      clearTimeout(retry);
      const before = ws;
      ws = null;
      before?.close();
      connect();
    };
    live.add(again);
  }

  return {
    publish(event, data) {
      // a closed channel never flushes its queue
      if (closed) return;
      const msg = JSON.stringify({ topic, event, data });
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(msg);
      else {
        // what waits for the socket is the last of what was said: a tab left
        // offline for an hour does not hold an hour of events to replay
        queue.push(msg);
        if (queue.length > MAX_QUEUED) queue.splice(0, queue.length - MAX_QUEUED);
      }
    },
    close() {
      closed = true;
      if (globalThis.__BORGO_RESUME__ !== false) live.delete(again);
      clearTimeout(retry);
      ws?.close();
    },
  };
}

// the subscriptions on a socket of their own, each by how it dials again; and
// what else is one reader's: mutation.ts's changes on their way (2.0)
export const live = new Set<() => void>();

/**
 * Makes every subscription of the page forget where it stood and dial again:
 * each is judged by `CanSubscribe` with the session the browser holds now,
 * and is told `onOpen({ reconnected: true, recovered: false })`. For a page
 * that changes who is signed in without a reload. A position and its token
 * are the relay's word to one reader; with borgo's session the relay refuses
 * them from another, and an app whose `CanSubscribe` reads something else -
 * a header, a token of its own - has to call this at its sign-in and
 * sign-out, since there a token cannot tell one reader from the next.
 * Since 2.0 `useShown` and `useMutation` forget their calls on their way too:
 * the changes of one reader are not shown to the next.
 * Browser-only.
 */
export function resubscribe(): void {
  for (const again of [...live]) again();
  shared?.resubscribeShared();
}

// loaded by the first subscription that asks to share: a page that never does
// is not sent the code
let shared: typeof import("./shared-socket") | undefined;
let loading: Promise<unknown> | undefined;

function joinWhenLoaded(topic: string, onEvent: (event: any, data: any) => void, options: SubscribeOptions): Channel {
  // on the server this throws here, at the call, as a socket of its own would
  void location.host;
  let channel: Channel | undefined;
  let closed = false;
  const early: [event: string, data?: unknown][] = [];
  loading ??= import("./shared-socket").then(
    (loaded) => void (shared = loaded),
    // gone with a deploy, or the network was: the next call asks again
    () => void (loading = undefined),
  );
  loading.then(() => {
    if (closed) return;
    // without it the subscription is still owed: on a socket of its own
    channel = shared ? shared.joinShared(topic, onEvent, options) : subscribe(topic, onEvent, { ...options, shared: false });
    for (const [event, data] of early) channel.publish(event, data);
  });
  return {
    publish(event: string, data?: unknown) {
      if (closed) return;
      if (channel) channel.publish(event, data);
      else if (early.push([event, data]) > MAX_QUEUED) early.shift();
    },
    close() {
      closed = true;
      channel?.close();
    },
  };
}

// Goes to a page from code, as a clicked link would: the loader's props are
// fetched, the route's chunk loaded, the history entry pushed - or replaced -
// and nothing is reloaded. For what no link expresses: a keyboard shortcut, a
// notification that was clicked, the end of something that was not a form.
//
// Where there is no client navigation to take - a page with hydrate = false,
// a static export, another origin - the browser goes there itself, so the call
// always arrives. Only http(s) destinations: a "javascript:" url is refused,
// here as everywhere a url is handed to the browser.
export function navigate(to: string | URL, options: { replace?: boolean } = {}): Promise<void> {
  if (globalThis.__BORGO_BROWSER__ !== true && typeof location === "undefined") {
    throw new Error("navigate() runs in the browser: on the server a loader or an action returns redirect(to)");
  }
  const dest = new URL(String(to), location.href);
  if (dest.protocol !== "http:" && dest.protocol !== "https:") {
    throw new Error(`navigate(): ${JSON.stringify(String(to))} is not an http(s) address`);
  }
  const navigator = clientNavigator();
  if (!navigator || dest.origin !== location.origin) {
    if (options.replace) location.replace(dest.href);
    else location.assign(dest.href);
    return Promise.resolve();
  }
  return navigator.navigate(dest, options.replace === true);
}

// double-submit in two halves: a form action echoes the cookie in a hidden
// field, a proxied /api/* route in a header - the one thing a cross-site
// simple form post (no preflight) cannot set
export const CSRF_FIELD = "__borgo_csrf";
export const CSRF_HEADER = "X-CSRF-Token";

// What borgo's two cookies are called where they are Secure: a browser takes this name
// from the host itself alone, never from a page of a sibling subdomain. The
// bare names are for plain http, and are read over https until 3.0
export const HOST_PREFIX = "__Host-";

/**
 * Reads borgo's CSRF token out of a cookie header (or `document.cookie`), for
 * a hand-rolled `fetch` that posts a form body: send it as `CSRF_FIELD`.
 *
 * Conflicting duplicates read as `""`, like the Go side with two session
 * cookies: the browser cannot verify a token to break the tie, and guessing
 * may echo one an attacker planted. Identical duplicates read normally. Over
 * https the cookie is `__Host-borgo_csrf`, and a bare one beside it is not read.
 */
export function csrfCookieValue(header: string | null): string {
  return tokenNamed(header, HOST_PREFIX + CSRF_COOKIE) ?? tokenNamed(header, CSRF_COOKIE) ?? "";
}

// null: no cookie of that name
function tokenNamed(header: string | null, name: string): string | null {
  let value: string | null = null;
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1 || part.slice(0, eq).trim() !== name) continue;
    const found = part.slice(eq + 1).trim();
    if (value !== null && value !== found) return "";
    value = found;
  }
  return value;
}

// The token of this browser, issued here when no page has issued one yet:
// the server sets the cookie with the first document that has a use for it,
// and a page that had none - a form reached by a client navigation, a call
// to /api from a page without forms - asks here. A cookie a script can set
// is one a script could always read: the double submit compares what the
// request carries with what the browser holds, and a page of another
// origin can do neither. Duplicates that disagree stay unreadable: which
// of them to replace cannot be told from here.
export function browserCsrfToken(): string {
  const held = csrfCookieValue(document.cookie);
  // there, and not readable
  if (held || /(^|;)\s*(__Host-)?borgo_csrf\s*=/.test(document.cookie)) return held;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const https = location.protocol === "https:";
  document.cookie = `${https ? HOST_PREFIX : ""}${CSRF_COOKIE}=${token}; Path=/; SameSite=Lax${https ? "; Secure" : ""}`;
  // read back: a browser that refuses cookies holds none, and the token is
  // only worth echoing when it does
  return csrfCookieValue(document.cookie);
}

/**
 * `fetch` with borgo's CSRF header attached on unsafe methods: a plain
 * `fetch("/api/x", { method: "POST" })` from a hydrated page answers 403.
 * Loaders and actions need none of this, their `api` client never crosses the
 * proxy. Browser-only: it reads `document.cookie`.
 */
export function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  // through Request, not a merge of init: for `apiFetch(new Request(...))` the
  // method and headers live on the input, not in init
  const request = new Request(input as RequestInfo, init);
  // same-origin only: the token authenticates this app's proxy, and app
  // code passing an absolute external url - a webhook, a third-party api -
  // was shipping the csrf token to that origin (measured). Request resolved
  // the url already, so the comparison is exact
  const sameOrigin =
    (globalThis.__BORGO_BROWSER__ !== true && typeof location === "undefined") || new URL(request.url).origin === location.origin;
  if (!sameOrigin || !unsafeMethod(request.method) || (globalThis.__BORGO_BROWSER__ !== true && typeof document === "undefined")) return fetch(request);
  if (!request.headers.has(CSRF_HEADER)) {
    const token = browserCsrfToken();
    if (token) request.headers.set(CSRF_HEADER, token);
  }
  // It may be a sign-out, or change what a page was fetched ahead with: whoever holds such pages lets them go (tab.ts).
  // An event of the window, since an island and a client entry call a copy of this file that knows of no page; and before
  // whoever waits for the answer goes on
  // (what an answer named is read only by the pages of an app that imports borgo-framework/mutation)
  const changed = (res?: Response) => dispatchEvent(new CustomEvent(CHANGED, { detail: globalThis.__BORGO_MUTATIONS__ !== false && !!res?.headers.has("X-Borgo-Stale") }));
  const sent = fetch(request);
  sent.then(changed, () => changed());
  return sent;
}

// Paints the page in a theme and keeps the choice for the pages after it -
// and, in an app whose theme.ts says sync, repaints the visitor's other tabs.
// null takes the choice back: no cookie, and theme.ts's default. An axis of
// theme.ts is chosen by its name, { density: "compact" }, or taken back with
// null. Browser-only; on the server there is no page to paint
export function setTheme(choice: ThemeChoice): void {
  const parts = typeof document === "undefined" ? null : readChoice(choice);
  if (!parts) return;
  for (const { axis, value } of parts) document.cookie = themeCookie(value, location.protocol === "https:", axis);
  paintLook(lookOfChoice(parts));
  announceTheme(choice);
}
