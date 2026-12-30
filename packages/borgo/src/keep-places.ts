// How many fills of kept components run at once (keep-server.ts). A fill goes on
// when whoever began it leaves: its copy is for the next visitor. So the bound a
// page is under - the front's, on the requests in flight - says nothing of them,
// and a client that asked for many addresses and hung up left a call to the api
// running for each. Here they have places of their own, a client a share of
// those, and a line that is bounded as well: past it a component is drawn in its
// place, inside the request that wants it, and ends with it.

/** How long a fill waits in line, as a request waits for a render in the front. */
const LINE_MS = 1_000;
/** For each place, how many may wait: a page may hold a long list of kept cards. */
const LINE_FOR_EACH = 4;
// a quarter and eight more, never more than there are: the front's rule for a client's requests (inflightPerClient, guard.go)
const shareOf = (all: number) => Math.min(all, Math.ceil(all / 4) + 8);

export type Place = {
  /** Whether it has its place: at once, or when its turn comes. False: nobody waits for it any more, or it waited too long. */
  readonly got: true | Promise<boolean>;
  /** One more request waits for this fill: its client is one it may be counted for. */
  join(client: string, signal: AbortSignal | undefined): void;
  /** The fill is over. */
  release(): void;
};
const FREE: Place = { got: true, join() {}, release() {} };

// `client`: whose share it is in, once it has its place
type Held = { client: string; has: boolean };
type Waiting = Held & { clients: Set<string>; there: number; settle: (got: boolean) => void };

export class FillPlaces {
  private running = 0;
  private readonly held = new Map<string, number>();
  private readonly line = new Set<Waiting>();
  private readonly inLine = new Map<string, number>();
  private readonly share: number;
  private readonly longest: number;
  private readonly shareOfLine: number;

  /** `most`: how many run at once; 0 for no limit. A client is a word of the front's, "" where it says none: then there is no share. */
  constructor(private readonly most: number, private readonly wait = LINE_MS) {
    this.share = shareOf(most);
    this.longest = most * LINE_FOR_EACH;
    this.shareOfLine = shareOf(this.longest);
  }

  private room(client: string): boolean {
    return this.running < this.most && (client === "" || (this.held.get(client) ?? 0) < this.share);
  }
  private take(client: string): void {
    this.running++;
    this.held.set(client, (this.held.get(client) ?? 0) + 1);
  }
  private give(client: string): void {
    this.running--;
    less(this.held, client);
    for (const one of this.line) {
      if (this.running >= this.most) return;
      this.serve(one);
    }
  }
  // the place of one in line, in the share of whichever client waits for it and has room
  private serve(one: Waiting): void {
    for (const client of one.clients) {
      if (!this.room(client)) continue;
      this.take(client);
      one.client = client;
      one.has = true;
      one.settle(true);
      return;
    }
  }

  /** A place if there is one now: for what nobody waits for. */
  now(client: string): Place | null {
    if (!this.most) return FREE;
    if (!this.room(client)) return null;
    this.take(client);
    return this.placed({ client, has: true }, true);
  }

  /** A place, or one in line; null where the line is full. `signal`: of the request that wants it. */
  enter(client: string, signal: AbortSignal | undefined): Place | null {
    const at = this.now(client);
    if (at) return at;
    if (this.line.size >= this.longest || (client !== "" && (this.inLine.get(client) ?? 0) >= this.shareOfLine)) return null;
    this.inLine.set(client, (this.inLine.get(client) ?? 0) + 1);
    let settle!: (got: boolean) => void;
    const got = new Promise<boolean>((resolve) => (settle = resolve));
    const one: Waiting = {
      client,
      has: false,
      clients: new Set(),
      there: 0,
      settle: (placed) => {
        clearTimeout(timer);
        this.line.delete(one);
        less(this.inLine, client);
        settle(placed);
      },
    };
    const timer = setTimeout(() => one.settle(false), this.wait);
    this.line.add(one);
    const place = this.placed(one, got, one);
    place.join(client, signal);
    return place;
  }

  private placed(held: Held, got: Place["got"], one?: Waiting): Place {
    return {
      got,
      join: (another, signal) => {
        if (!one || !this.line.has(one)) return;
        one.there++;
        one.clients.add(another);
        const left = () => {
          if (--one.there === 0 && this.line.has(one)) one.settle(false);
        };
        if (signal?.aborted) return left();
        signal?.addEventListener("abort", left, { once: true });
        this.serve(one);
      },
      release: () => {
        if (!held.has) return;
        held.has = false;
        this.give(held.client);
      },
    };
  }

  /** For a test: how many run, and how many wait. */
  get state(): { running: number; waiting: number; clients: number } {
    return { running: this.running, waiting: this.line.size, clients: this.held.size + this.inLine.size };
  }
}

const less = (counts: Map<string, number>, client: string) => {
  const now = (counts.get(client) ?? 0) - 1;
  if (now > 0) counts.set(client, now);
  else counts.delete(client);
};
