// The copies of kept components in one render process, and what the front says
// was purged (docs/design/component-cache.md, purgelog.go). Two bounded
// things: how much is held, and by whom.

import type { KeptIslands } from "./island-server";

// what stands between two pieces of html, and is put there anew in each document
export type Hole =
  // a client component: its props as text, and what the elements around it ask of its own
  | { type: unknown; props: string; fmt: object }
  // an island of another framework
  | { island: { put: (watch: any, text: (said: string) => string) => unknown; chars: number }; fmt: object };

export type Copy = {
  /** The html, cut where one of the holes is, and each piece of it at the places of its ids. */
  html: readonly (readonly string[])[];
  /** One less than the pieces. */
  holes: readonly Hole[];
  /** How many React islands are in the html. */
  islands: number;
  /** What their markers say for the key of a page, and the row of each. */
  told?: KeptIslands | null;
  /** What stands where an id goes in the text of an island. */
  token: string;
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
type Group = { copies: Map<string, Held>; bytes: number; tenant: Tenant };
type Tenant = { bytes: number; count: number; groups: Set<Group> };

export class KeepStore {
  private readonly groups = new Map<string, Group>();
  private readonly where = new Map<string, string>();
  private readonly tenants = new Map<string, Tenant>();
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
    // (a piece is an object of its own beside its letters)
    const pieces = copy.html.reduce((sum, one) => sum + one.length * 64, 0) + copy.holes.length * 256;
    let chars = key.length;
    let wide = false;
    for (const pieces of copy.html) {
      for (const piece of pieces) {
        chars += piece.length;
        wide ||= /[^\x00-\xff]/.test(piece);
      }
    }
    // (an island's words are not looked at: as wide as they can be)
    for (const hole of copy.holes) chars += "island" in hole ? hole.island.chars * 2 : hole.props.length * 2;
    for (const [id, row] of copy.told?.rows ?? []) chars += (id.length + row.length) * 2;
    // what a string weighs in memory, and about what the rest of an entry does
    const bytes = chars * (wide ? 2 : 1) + pieces + 512;
    if (bytes > this.each || (this.most > 0 && bytes > this.most)) return;
    const of = `${copy.tenant}\n${copy.name}`;
    let group = this.groups.get(of);
    if (!group) {
      let tenant = this.tenants.get(copy.tenant);
      if (!tenant) this.tenants.set(copy.tenant, (tenant = { bytes: 0, count: 0, groups: new Set() }));
      this.groups.set(of, (group = { copies: new Map(), bytes: 0, tenant }));
      tenant.groups.add(group);
    }
    group.copies.set(key, { copy, bytes });
    group.bytes += bytes;
    group.tenant.bytes += bytes;
    group.tenant.count++;
    this.bytes += bytes;
    this.where.set(key, of);
    while (this.where.size > this.entries || (this.most > 0 && this.bytes > this.most)) this.evict();
  }

  delete(key: string): void {
    const of = this.where.get(key);
    if (of === undefined) return;
    const group = this.groups.get(of)!;
    const { bytes, copy } = group.copies.get(key)!;
    const { tenant } = group;
    group.copies.delete(key);
    group.bytes -= bytes;
    tenant.bytes -= bytes;
    tenant.count--;
    this.bytes -= bytes;
    this.where.delete(key);
    if (group.copies.size > 0) return;
    this.groups.delete(of);
    tenant.groups.delete(group);
    if (tenant.groups.size === 0) this.tenants.delete(copy.tenant);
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
    const share = (bytes: number, count: number) => (this.most > 0 ? bytes / this.most : 0) + count / this.entries;
    let [fullest, most]: [Tenant | undefined, Group | undefined] = [undefined, undefined];
    let of = -1;
    for (const tenant of this.tenants.values()) {
      const its = share(tenant.bytes, tenant.count);
      if (its > of) [fullest, of] = [tenant, its];
    }
    of = -1;
    for (const group of fullest!.groups) {
      const its = share(group.bytes, group.copies.size);
      if (its > of) [most, of] = [group, its];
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
