// What a visitor who hung up leaves running. The front counts the requests it
// has in flight, and gives a place back the moment its visitor is gone; the
// loaders of that request and the calls they made to the api go on, because
// nobody but the app knows whom else they are for. So asking and hanging up a
// thousand times began a thousand of them. Here such a request is counted from
// when its visitor leaves until its own work is over, and the next request of a
// client that has as many as its share waits for one of them.
//
// The front hangs up too, in the place of a visitor who is still there: on its
// own question about a guarded copy, when no live place is free for it. That
// work goes on as well, and counts the same.
//
// Nothing else is: not a request whose visitor is there, which the front counts,
// nor what a page that was answered leaves behind it. And there is no total: the
// front let them all in, and a client must not be refused for what others left.
//
// Word that a visitor has left comes later than the place it gave back, and on
// a busy machine many come before it. But the front has no more requests of one
// client in flight than its share, which it states, so of those that wait for an
// answer whatever is above that has left, heard of or not. Of a page that
// streams, whose answer is made, only word tells.

/** How long a request waits for one, as it does in the front. */
const WAIT_MS = 1_000;
/** BORGO_RENDER_TIMEOUT's default: when the front gives up on an answer. */
const LIMIT_MS = 30_000;

/** How many places of `all` one client may hold (placesPerClient, limits.go): a quarter and eight more, and one at least is left to others wherever there are two. */
export const shareOf = (all: number) => Math.min(Math.max(1, all - 1), Math.ceil(all / 4) + 8);

/** A duration as Go writes it, in milliseconds: 30s, 1m30s, 500ms. Null for what is none, or is not above zero. */
export function goDuration(said: string | undefined): number | null {
  if (!said || !/^\+?(\d+(\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)((\d+(\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h))*$/.test(said)) return null;
  const unit: Record<string, number> = { ns: 1e-6, us: 1e-3, µs: 1e-3, μs: 1e-3, ms: 1, s: 1e3, m: 6e4, h: 36e5 };
  let ms = 0;
  for (const [, n, of] of said.matchAll(/([\d.]+)([a-zµμ]+)/g)) ms += Number(n) * unit[of!]!;
  return ms > 0 ? ms : null;
}

// Whether a visitor has left is read off its request, when a client has as many
// going as its share: a listener on every request cost a small page more than
// all the rest of this file.

/** One request: its answer and its calls to the api, which count once its visitor has left. */
export class Visit {
  private open = 1;
  /** Whether its answer is made: the front may have given its place back. */
  made = false;
  readonly since = performance.now();
  /** `gone`: whether its visitor hung up before the answer was sent. */
  constructor(private readonly visits: Visits, readonly client: string, readonly gone: () => boolean) {
    visits.take(this);
  }
  begun(): void {
    // (a part that streams may ask for more after everything was over: that is work again)
    if (this.open++ === 0) this.visits.take(this);
  }
  ended(): void {
    if (--this.open === 0) this.visits.give(this);
  }
  /** Its answer is made: what it still has running counts only if its visitor left. */
  answered(): void {
    this.made = true;
    this.ended();
    if (this.open) this.visits.roomFor(this.client);
  }
}

export class Visits {
  // what every client has going, whether it is still there or not
  private readonly going = new Map<string, Set<Visit>>();
  // who waits for something of its own to be over
  private readonly line = new Map<string, Set<() => void>>();
  private readonly share: number;
  // the most the front has of one client, as it said last; nothing is known without
  private front = Infinity;

  /** `most`: how many requests the front has here at once; `limit`: for how long one is counted from its beginning, so that work which never ends does not count for good. */
  constructor(most: number, private readonly limit = LIMIT_MS, private readonly wait = WAIT_MS) {
    this.share = shareOf(most);
  }

  take(visit: Visit): void {
    const of = this.going.get(visit.client);
    if (of) of.add(visit);
    else this.going.set(visit.client, new Set([visit]));
  }
  give(visit: Visit): void {
    const of = this.going.get(visit.client);
    if (!of?.delete(visit)) return;
    if (!of.size) this.going.delete(visit.client);
    this.roomFor(visit.client);
  }
  /** Lets in who waits, one after the other, while there is room. */
  roomFor(client: string): void {
    for (const go of this.line.get(client) ?? []) {
      if (!this.room(client)) return;
      go();
    }
  }
  private room(client: string): boolean {
    const of = this.going.get(client);
    if (!of || of.size < this.share) return true;
    const before = performance.now() - this.limit;
    let left = 0;
    let there = 0;
    for (const visit of of) {
      // what is past its time has had it, and is not held for a visitor who is there either
      if (visit.since <= before) of.delete(visit);
      else if (visit.gone()) left++;
      else if (!visit.made) there++;
    }
    if (!of.size) this.going.delete(client);
    // (who asks for room is one of the front's)
    return left + Math.max(0, there - (this.front - 1)) < this.share;
  }

  /** A request of this client, begun now or once enough of what it left is over; null when that was not in time. `front`: how many of one client the front has at most, as it states it. */
  enter(client: string, gone: () => boolean, front?: () => string | null): Visit | Promise<Visit | null> {
    if ((this.going.get(client)?.size ?? 0) >= this.share) this.front = Number(front?.()) || Infinity;
    if (this.room(client)) {
      // (nobody is told when a time is over: it is found here, and those who wait come first)
      this.roomFor(client);
      if (this.room(client)) return new Visit(this, client, gone);
    }
    return new Promise((resolve) => {
      const line = this.line.get(client) ?? new Set();
      const over = (visit: Visit | null) => {
        clearTimeout(timer);
        line.delete(go);
        if (!line.size && this.line.get(client) === line) this.line.delete(client);
        resolve(visit);
      };
      const go = () => over(new Visit(this, client, gone));
      const timer = setTimeout(() => (this.room(client) ? go() : over(null)), this.wait);
      this.line.set(client, line.add(go));
    });
  }

  /** For a test: how many it holds, whether their visitor is there or not. */
  get held(): number {
    return [...this.going.values()].reduce((sum, of) => sum + of.size, 0);
  }
  /** For a test. */
  get state(): { left: number; clients: number; waiting: number } {
    const sizes = (of: Map<string, Set<unknown>>) => [...of.values()].reduce((sum, one) => sum + one.size, 0);
    const left = [...this.going.values()].map((of) => [...of].filter((visit) => visit.gone()).length).filter(Boolean);
    return { left: left.reduce((sum, n) => sum + n, 0), clients: left.length, waiting: sizes(this.line) };
  }
}
