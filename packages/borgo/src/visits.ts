// What a visitor who hangs up leaves running. The front counts the requests it
// has in flight, and gives a place back the moment its visitor is gone; the
// loaders of that request and the calls they made to the api go on, because
// nobody but the app knows whom else they are for. So asking and hanging up a
// thousand times began a thousand of them. Here a request has a place until its
// own work is over, whoever has left: its loaders, and the api() calls they
// made, waited for or not. The next request of a client that has as many as its
// share waits for one of its own to be over, and nobody else does.
//
// The front lets in no more than these at once, so a request finds a place taken
// only by what somebody left behind.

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

/** One request, for as long as something of its own runs. */
export class Visit {
  /** What of it runs: its answer until it is made, and each call to the api. */
  private open = 1;
  since = performance.now();
  constructor(private readonly visits: Visits, readonly client: string) {}
  begun(): void {
    // (a part that streams may ask for more after everything was over: that is work again)
    if (this.open++ === 0) this.visits.take(this);
  }
  ended(): void {
    if (--this.open === 0) this.visits.give(this);
  }
}

type Waiting = { client: string; settle: (visit: Visit | null) => void };

export class Visits {
  // those that hold a place, in the order they took it
  private readonly held = new Set<Visit>();
  private readonly clients = new Map<string, number>();
  private readonly line = new Set<Waiting>();
  private readonly share: number;

  /** `most`: how many places; `limit`: for how long one is held at most, so that work which never ends does not hold it for good. */
  constructor(private readonly most: number, private readonly limit = LIMIT_MS, private readonly wait = WAIT_MS) {
    this.share = shareOf(most);
  }

  private room(client: string): boolean {
    return this.held.size < this.most && (this.clients.get(client) ?? 0) < this.share;
  }
  take(visit: Visit): void {
    visit.since = performance.now();
    this.held.add(visit);
    this.clients.set(visit.client, (this.clients.get(visit.client) ?? 0) + 1);
  }
  give(visit: Visit): void {
    if (!this.held.delete(visit)) return;
    const left = this.clients.get(visit.client)! - 1;
    if (left) this.clients.set(visit.client, left);
    else this.clients.delete(visit.client);
    for (const one of this.line) {
      if (this.held.size >= this.most) return;
      if (this.room(one.client)) one.settle(this.enter(one.client) as Visit);
    }
  }
  // what is past its time has had its place: looked for only by who finds none
  private expire(): void {
    const before = performance.now() - this.limit;
    for (const visit of this.held) {
      if (visit.since > before) return;
      this.give(visit);
    }
  }

  /** A place, now or when one of the client's own is over; null when none was in time. */
  enter(client: string): Visit | Promise<Visit | null> {
    if (!this.room(client)) this.expire();
    if (this.room(client)) {
      const visit = new Visit(this, client);
      this.take(visit);
      return visit;
    }
    return new Promise((resolve) => {
      const one: Waiting = {
        client,
        settle: (visit) => {
          clearTimeout(timer);
          this.line.delete(one);
          resolve(visit);
        },
      };
      const timer = setTimeout(() => {
        this.expire();
        // (that may have been its turn)
        if (this.line.has(one)) one.settle(null);
      }, this.wait);
      this.line.add(one);
    });
  }

  /** For a test. */
  get state(): { held: number; clients: number; waiting: number } {
    return { held: this.held.size, clients: this.clients.size, waiting: this.line.size };
  }
}
