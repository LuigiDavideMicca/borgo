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
}

export class Visits {
  // what every client has going, whether it is still there or not
  private readonly going = new Map<string, Set<Visit>>();
  // who waits for something of its own to be over
  private readonly line = new Map<string, Set<() => void>>();
  private readonly share: number;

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
    if (this.line.has(visit.client) && this.room(visit.client)) this.wake(visit.client);
  }
  private wake(client: string): void {
    for (const go of this.line.get(client) ?? []) go();
  }
  private room(client: string): boolean {
    const of = this.going.get(client);
    if (!of || of.size < this.share) return true;
    const before = performance.now() - this.limit;
    let left = 0;
    for (const visit of of) {
      // what is past its time has had it, and is not held for a visitor who is there either
      if (visit.since <= before) of.delete(visit);
      else if (visit.gone()) left++;
    }
    if (!of.size) this.going.delete(client);
    return left < this.share;
  }

  /** Whether a request of this client may begin: now, or once enough of what it left is over; false when that was not in time. */
  lets(client: string): true | Promise<boolean> {
    if (this.room(client)) {
      // (nobody is told when a time is over: it is found here, for those who wait too)
      this.wake(client);
      return true;
    }
    return new Promise((resolve) => {
      const line = this.line.get(client) ?? new Set();
      const go = () => {
        clearTimeout(timer);
        line.delete(go);
        if (!line.size) this.line.delete(client);
        resolve(this.room(client));
      };
      const timer = setTimeout(go, this.wait);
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
