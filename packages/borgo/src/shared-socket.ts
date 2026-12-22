// One socket for the subscriptions of a page that asked to share it:
// subscribe(topic, onEvent, { shared: true }).
//
// The topics of a socket are fixed by its handshake, where the server judges
// each with the session the browser holds at that moment. So nothing is ever
// added to an open socket: what a page subscribes to together dials together,
// a topic the page already holds is joined without a word to the server, and
// a new one later dials a socket of its own - judged then, as any subscribe
// is. Whatever has to dial again dials as one.

import type { SubscribeOptions } from "./index";

type Handle = {
  topic: string;
  onEvent: (event: unknown, data: unknown) => void;
  options: SubscribeOptions;
  queue: string[];
  link: Link | null;
  opened: boolean;
  closed: boolean;
  attempts: number;
};

type Seat = { handles: Set<Handle>; count?: unknown };

type Link = {
  ws: WebSocket;
  // the relay holds it, and has said so
  open: boolean;
  // how many topics it asked for: which of them a refusal means is known
  // only when it asked for one
  asked: number;
  seats: Map<string, Seat>;
  // topics given up before the relay had taken it
  left: string[];
};

// wsMaxTopics in websocket.go, and room in the 8 KiB an address may have
// (BORGO_MAX_URL): the first pinned by shared-socket.test.ts
const MAX_TOPICS = 32;
const MAX_QUERY = 4_000;
const MAX_QUEUED = 100;
// CLOSE_ORIGIN_REFUSED in index.ts
const REFUSED = 4403;

const links = new Set<Link>();
const waiting = new Set<Handle>();
let settling = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let retryAt = 0;

export function joinShared(
  topic: string,
  onEvent: (event: unknown, data: unknown) => void,
  options: SubscribeOptions,
) {
  // on the server this throws here, at the call, as a socket of its own would
  void location.host;
  const handle: Handle = { topic, onEvent, options, queue: [], link: null, opened: false, closed: false, attempts: 0 };
  waiting.add(handle);
  settleSoon();
  return {
    publish(event: string, data?: unknown) {
      if (handle.closed) return;
      const message = JSON.stringify({ topic, event, data });
      const link = handle.link;
      if (link?.open && link.ws.readyState === WebSocket.OPEN) link.ws.send(message);
      else {
        handle.queue.push(message);
        if (handle.queue.length > MAX_QUEUED) handle.queue.shift();
      }
    },
    close() {
      if (handle.closed) return;
      handle.closed = true;
      waiting.delete(handle);
      handle.link?.seats.get(topic)?.handles.delete(handle);
      settleSoon();
    },
  };
}

// after the code that is running now: the effects of one render are one
// change, and one closed and opened again by StrictMode is none
function settleSoon() {
  if (settling) return;
  settling = true;
  queueMicrotask(() => {
    settling = false;
    settle();
  });
}

// due: the time to dial again has come
function settle(due = false) {
  // joined first, so that a topic closed and taken up again is never let go
  for (const handle of [...waiting]) {
    for (const link of links) {
      const seat = link.seats.get(handle.topic);
      if (!seat) continue;
      waiting.delete(handle);
      seat.handles.add(handle);
      handle.link = link;
      if (link.open) joined(handle, seat);
      break;
    }
  }
  for (const link of [...links]) {
    for (const [topic, seat] of link.seats) {
      if (seat.handles.size) continue;
      link.seats.delete(topic);
      link.left.push(topic);
    }
    if (!link.seats.size) {
      links.delete(link);
      link.ws.close();
    } else if (link.open) sayLeft(link);
  }
  // a new subscription dials now, and takes along what was waiting to
  due ||= [...waiting].some((handle) => handle.attempts === 0);
  if (!waiting.size || due) {
    clearTimeout(retry);
    retry = undefined;
  }
  if (due) {
    const seats = new Map<string, Seat>();
    for (const handle of waiting) {
      const seat = seats.get(handle.topic) ?? { handles: new Set() };
      seat.handles.add(handle);
      seats.set(handle.topic, seat);
    }
    waiting.clear();
    let group = new Map<string, Seat>();
    let length = 0;
    for (const [topic, seat] of seats) {
      const size = encodeURIComponent(topic).length + 1;
      if (group.size && (group.size === MAX_TOPICS || length + size > MAX_QUERY)) {
        dial(group);
        group = new Map();
        length = 0;
      }
      group.set(topic, seat);
      length += size;
    }
    if (group.size) dial(group);
  }
}

function sayLeft(link: Link) {
  // a server of a release before drops this without a word, and goes on
  // sending what nobody here listens to until the socket ends
  for (const topic of link.left.splice(0)) link.ws.send(JSON.stringify({ leave: topic }));
}

function dial(seats: Map<string, Seat>) {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const topics = [...seats.keys()].map(encodeURIComponent).join(",");
  // batch=1: this client reads a frame holding several events
  const ws = new WebSocket(`${scheme}://${location.host}/ws?topics=${topics}&batch=1`);
  const link: Link = { ws, open: false, asked: seats.size, seats, left: [] };
  links.add(link);
  for (const seat of seats.values()) for (const handle of seat.handles) handle.link = link;

  ws.onmessage = (event) => {
    // the first word from the relay, a count at the latest, and not onopen:
    // a refusal is a socket opened and then closed, since a close code is all
    // a browser is told, and what had been published on it would be lost for
    // the topics that were not refused
    if (!link.open && links.has(link)) {
      link.open = true;
      sayLeft(link);
      for (const seat of [...seats.values()]) for (const handle of [...seat.handles]) joined(handle, seat);
    }
    let message: unknown;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    for (const one of Array.isArray(message) ? message : [message]) {
      const seat = one && seats.get(one.topic);
      if (!seat) continue;
      if (one.event === "__count") seat.count = one.data;
      for (const handle of [...seat.handles]) call(handle, () => handle.onEvent(one.event, one.data));
    }
  };
  ws.onclose = (event) => {
    if (!links.delete(link)) return;
    const handles = [...seats.values()].flatMap((seat) => [...seat.handles]);
    for (const handle of handles) handle.link = null;
    if (event.code === REFUSED) {
      if (link.asked > 1) {
        // one of the topics, or the page's origin: each asks for itself, and
        // the verdict of one is not the others'
        for (const [topic, seat] of [...seats]) {
          if (seat.handles.size) dial(new Map([[topic, { handles: seat.handles }]]));
        }
        return;
      }
      const reason = event.reason || "the relay refused this page's origin";
      for (const handle of handles) {
        call(handle, () => {
          handle.closed = true;
          if (handle.options.onRefused) handle.options.onRefused(reason);
          else console.error(`subscribe(${JSON.stringify(handle.topic)}): ${reason}`);
        });
      }
      return;
    }
    if (!handles.length) return;
    const attempts = Math.max(...handles.map((handle) => handle.attempts));
    for (const handle of handles) {
      handle.attempts = attempts + 1;
      waiting.add(handle);
    }
    // spread as subscribe's own redial is; the sockets that fell together
    // wait for one timer, the soonest, and come back as one
    const wait = Math.round(Math.min(30_000, 1_000 * 2 ** attempts) * (0.5 + Math.random() / 2));
    const at = Date.now() + wait;
    if (retry !== undefined && retryAt <= at) return;
    clearTimeout(retry);
    retryAt = at;
    retry = setTimeout(() => {
      retry = undefined;
      settle(true);
    }, wait);
  };
}

function joined(handle: Handle, seat: Seat) {
  handle.attempts = 0;
  for (const message of handle.queue.splice(0)) handle.link!.ws.send(message);
  const reconnected = handle.opened;
  handle.opened = true;
  call(handle, () => handle.options.onOpen?.({ reconnected }));
  // the server says the count when it changes, and for it nothing did
  if (seat.count !== undefined) call(handle, () => handle.onEvent("__count", seat.count));
}

// the page's own code: what it throws is the page's to see, and not the end of
// what the other subscriptions are told
function call(handle: Handle, f: () => void) {
  if (handle.closed) return;
  try {
    f();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
  }
}
