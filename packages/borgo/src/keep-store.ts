// The copies of kept components in one render process, and what the front says
// was purged (docs/design/component-cache.md, purgelog.go). Two bounded
// things: how much is held, and by whom.

export type Copy = {
  /** The html between the places of its ids. */
  html: readonly string[];
  /** Whose it is: "" in an app without tenants. */
  tenant: string;
  name: string;
  tags: readonly string[];
  /** When it is old, in ms; Infinity for one that is only purged. */
  until: number;
  /** What it asked for and nobody provided: under a page that does, it is not used. */
  contexts: ReadonlySet<object>;
  stores: ReadonlySet<object>;
  /** After a fill that failed: when an old copy may be asked for again. */
  rest?: number;
};
export type Purge = { tenant?: string; tag?: string };
/** Whether something is among what was purged. A purge without a tag is of everything, one without a tenant of everybody. */
export function purgedBy(purges: readonly Purge[]): (of: { tenant: string; tags: Iterable<string> }) => boolean {
  const all = new Set<string>();
  const tagged = new Map<string, Set<string>>();
  for (const { tenant = "", tag } of purges) {
    if (!tag) all.add(tenant);
    else if (tagged.has(tenant)) tagged.get(tenant)!.add(tag.normalize("NFC"));
    else tagged.set(tenant, new Set([tag.normalize("NFC")]));
  }
  return ({ tenant, tags }) => {
    if (all.has("") || all.has(tenant)) return true;
    for (const tag of tags) if (tagged.get("")?.has(tag) || tagged.get(tenant)?.has(tag)) return true;
    return false;
  };
}

export const KEEP_ENTRIES = 4096;
export const KEEP_COPY_BYTES = 1 << 20;
type Held = { copy: Copy; bytes: number };
// the copies of one component for one tenant, the longest unread first
type Group = { copies: Map<string, Held>; bytes: number; tenant: string };

export class KeepStore {
  private readonly groups = new Map<string, Group>();
  private readonly where = new Map<string, string>();
  bytes = 0;
  /** `most` bytes in all, 0 for no limit. */
  constructor(
    private readonly most: number,
    private readonly entries = KEEP_ENTRIES,
    private readonly each = KEEP_COPY_BYTES,
  ) {}

  get size(): number {
    return this.where.size;
  }

  get(key: string): Copy | undefined {
    const group = this.groups.get(this.where.get(key) ?? "");
    const held = group?.copies.get(key);
    if (!held) return undefined;
    group!.copies.delete(key);
    group!.copies.set(key, held);
    return held.copy;
  }

  set(key: string, copy: Copy): void {
    this.delete(key);
    let chars = key.length;
    let wide = false;
    for (const piece of copy.html) {
      chars += piece.length;
      wide ||= /[^\x00-\xff]/.test(piece);
    }
    // what a string weighs in memory, and about what the rest of an entry does
    const bytes = chars * (wide ? 2 : 1) + 512;
    if (bytes > this.each || (this.most > 0 && bytes > this.most)) return;
    const of = `${copy.tenant}\n${copy.name}`;
    let group = this.groups.get(of);
    if (!group) this.groups.set(of, (group = { copies: new Map(), bytes: 0, tenant: copy.tenant }));
    group.copies.set(key, { copy, bytes });
    group.bytes += bytes;
    this.bytes += bytes;
    this.where.set(key, of);
    while (this.where.size > this.entries || (this.most > 0 && this.bytes > this.most)) this.evict();
  }

  delete(key: string): void {
    const of = this.where.get(key);
    if (of === undefined) return;
    const group = this.groups.get(of)!;
    const { bytes } = group.copies.get(key)!;
    group.copies.delete(key);
    group.bytes -= bytes;
    this.bytes -= bytes;
    this.where.delete(key);
    if (group.copies.size === 0) this.groups.delete(of);
  }

  purge(purges: readonly Purge[]): void {
    const purged = purgedBy(purges);
    for (const group of [...this.groups.values()]) {
      for (const [key, { copy }] of [...group.copies]) if (purged(copy)) this.delete(key);
    }
  }

  // The copy longest unread, of the component that holds the most, of the
  // tenant that holds the most: a flood of one name pushes out its own
  private evict(): void {
    const share = ({ bytes, count }: { bytes: number; count: number }) => (this.most > 0 ? bytes / this.most : 0) + count / this.entries;
    const tenants = new Map<string, { bytes: number; count: number }>();
    for (const { tenant, bytes, copies } of this.groups.values()) {
      const sum = tenants.get(tenant) ?? { bytes: 0, count: 0 };
      tenants.set(tenant, { bytes: sum.bytes + bytes, count: sum.count + copies.size });
    }
    const fullest = [...tenants].reduce((a, b) => (share(b[1]) > share(a[1]) ? b : a))[0];
    let most: Group | undefined;
    for (const group of this.groups.values()) {
      if (group.tenant !== fullest) continue;
      if (!most || share({ bytes: group.bytes, count: group.copies.size }) > share({ bytes: most.bytes, count: most.copies.size })) most = group;
    }
    this.delete(most!.copies.keys().next().value!);
  }
}

// "<epoch>.<number>", as the front says it on every request
const read = (stated: string | null | undefined): { epoch: string; n: number } | null => {
  const at = stated?.lastIndexOf(".") ?? -1;
  const n = at > 0 ? Number(stated!.slice(at + 1)) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? { epoch: stated!.slice(0, at), n } : null;
};

/**
 * What this process knows of the front's purges. Nothing is looked up, joined
 * or stored for a request until all that was purged before it was applied.
 */
export class PurgeCount {
  private known: { epoch: string; n: number } | null = null;
  // the newest an answer of the api said: a handler that purges is heard
  // before the page of the same request is drawn
  private heard: { epoch: string; n: number } | null = null;
  private asking: Promise<void> | null = null;
  constructor(
    /** Asks the front what was purged after a number. */
    private readonly ask: (since: string) => Promise<{ now: string; known: boolean; purges: Purge[] | null }>,
    private readonly apply: (purges: readonly Purge[]) => void,
  ) {}

  hear(stated: string | null): void {
    const said = read(stated);
    if (said && (this.heard?.epoch !== said.epoch || said.n > this.heard.n)) this.heard = said;
  }

  /** True once everything the request says was purged is gone. False, in a promise or not: nothing may be kept for it. */
  settled(stated: string | null): boolean | Promise<boolean> {
    let said = read(stated);
    // a front that numbers nothing has not read yet that components are kept
    if (!said) return false;
    if (this.heard?.epoch === said.epoch && this.heard.n > said.n) said = this.heard;
    // nothing is kept yet, so nothing was missed
    this.known ??= said;
    return this.covers(said) || this.catchUp(said);
  }

  private covers(said: { epoch: string; n: number }): boolean {
    return this.known?.epoch === said.epoch && this.known.n >= said.n;
  }

  private async catchUp(said: { epoch: string; n: number }): Promise<boolean> {
    // twice: the answer on its way may have been asked for before this purge
    for (let i = 0; i < 2 && !this.covers(said); i++) await (this.asking ??= this.pull().finally(() => (this.asking = null)));
    return this.covers(said);
  }

  private async pull(): Promise<void> {
    const from = this.known;
    let now: { epoch: string; n: number } | null = null;
    let missed: Purge[] | null = null;
    try {
      const said = await this.ask(from ? `${from.epoch}.${from.n}` : "");
      now = read(said.now);
      if (said.known && Array.isArray(said.purges)) missed = said.purges;
    } catch {
      // nobody can say what was missed: all of it
    }
    this.known = now;
    this.apply(missed && now ? missed : [{}]);
  }
}
