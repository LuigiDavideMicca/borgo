// The server's half of borgo-framework/keep (docs/design/component-cache.md).
// A kept component is drawn as nobody, with only what its key says, in a
// render, an async context and a memory of its own: a fill. What it reads all
// the same is refused, and then nothing is kept: the visitor is drawn it in
// its place, as any component. What was kept is in keep-store.ts, and is used
// only for a request whose front's purges were all applied.
import { AsyncLocalStorage } from "node:async_hooks";
import { csrfRuntime, withI18n, withIslandWatch, withSite, withTheme } from "./internal";
import type { IslandWatch } from "./adapter-islands";
import { PageIslands } from "./island-server";
import { LANGUAGE_HEADER } from "./i18n";
import { pageLanguage, pagePayload, serverTranslator, type I18nRuntime } from "./i18n-server";
import { areTags, type Kept, type KeepSlot, type Live } from "./keep";
import { carryProps, decodeProps, encodeProps, keepKey, KeepRefusal } from "./keep-key";
import { KEEP_COPY_BYTES, KeepStore, purgedBy, PurgeCount, type Copy, type Hole, type Purge } from "./keep-store";
import { FillPlaces, type Place } from "./keep-places";
import { FILL_HEADER, READ_HEADER } from "./route-serve";
import { answers as fetched, drawing, fillAmbient, fillHere, ignoreStore, inFill, nothingIn, outOfFill, type Watching } from "./keep-watch";
import { cookieLost, drawLive, liveParts, liveProps, namesAbove, readLiveAsk, type DrawnPart, type LiveAsk, type LivePart, type LivePlaces, type LiveRefusal, type PageEnd, type PartLines } from "./live-server";
import { createTranslator } from "./messages";
import { OnlyIfDrawn } from "./only-if-drawn";
import { nobodysPermissions, permissionsOf } from "./given-permissions";
import type { GivenPermissions } from "./permission-types";
import { withApi, type PageApi } from "./api-context";
import { withPermissions } from "./permission-context";
import { PAGE_HEADER, PRIVATE_RENDER_HEADER, permissionSlot, type PermissionAnswer, type PermissionScope } from "./permission-scope";
import { RequestStore, lost, rawStore } from "./request-store";
import type { ApiClient } from "./api";
import type { LoaderContext, Route } from "./router";
import { placeFact } from "./tenants";
import { SITE_HEADER, type Site } from "./sites";
import { TENANT_HEADER, tenantName } from "./tenants-server";
import { RENDER_ERRORED_HEADER } from "./isr";
import { CLIENT_HEADER, countryFrom, envInt, localsFrom, onceFor, pageAddress, requestApiClient, sessionFrom, SESSION_HEADER, LOCALS_HEADER, NO_LIVE_HEADER, SHARED_RENDER_HEADER, STRICT_RENDER_HEADER, UNKEPT_HEADER } from "./util";

/** On a shared render: for how many milliseconds what is in it is good, and its tags. */
export const KEPT_HEADER = "X-Borgo-Kept";
/** How many purges the front has seen: purgelog.go. */
export const PURGED_HEADER = "X-Borgo-Purged";
const PURGED_PATH = "/__borgo/purged";
const KEEP_BYTES = 32 << 20;
// what a page may say of the tags of its components, in a header
const TAGS_BYTES = 8 << 10;
// a fill that hangs does not hold its key for good
const FILL_MS = 30_000;
// as many of them at once as the front asks the render service for pages: BORGO_MAX_RENDERS, and its default (limits.go)
const MOST_FILLS = 64;
// an old copy is not asked for again at once after a fill of it failed
const REST_MS = 5_000;
// a component that was refused is not drawn twice for each of its visitors
const REFUSED_FOR = 5_000;
const REFUSED_MOST = 1_024;

type Element = import("react").ReactElement;
type Node = import("react").ReactNode;
type Around = { ctx: { context: object; parent: Around["ctx"] } | null; fmt: { mode: number; scope: number }; plain: boolean; wire?: boolean };
type Engine = {
  RawHtml: unknown;
  Left: unknown;
  Placed: unknown;
  Unsupported: new () => Error & { reason: string };
  renderToHtml(element: unknown, options: object): string | Promise<{ shell: string; rest: AsyncIterable<string> }>;
  around(): Around | null;
  // whose the render in hand is, as it was given
  drawing(): unknown;
};

// what server.ts knows of the app, and of a request
export type KeepWiring = {
  // BORGO_ENGINE=2 is set
  asked: boolean;
  React: typeof import("react");
  renderToReadableStream: (element: any, init: any) => Promise<ReadableStream>;
  dev: boolean;
  // borgo's own (ssr-string/index.ts), or react-dom/server's, which has neither
  renderer: { engine?: () => Engine | null; state?: () => Promise<unknown> };
  layers: () => object | undefined;
  // null in an app without tenants
  tenantOf: ((req: Request) => { tenant: { id: string; origin: string }; stamp: string }) | null;
  // null without sites.ts; undefined where the front said no site of the app's
  siteId: ((req: Request) => string | undefined) | null;
  siteFor: (req: Request) => Site | null;
  // of i18n.ts and of theme.ts
  languages: I18nRuntime | null;
  look: ((req: Request) => { theme: NonNullable<LoaderContext["theme"]>; axes: Record<string, string> }) | null;
  // whether the go front is what asks
  render: boolean;
  api: string;
  apiDefaults: Record<string, string>;
  retries: number;
  // the visitor's own client, for a component drawn in its place; `heard`: told of each answer
  apiFor: (req: Request, onSetCookie?: undefined, heard?: (call: string, res: Response) => void) => ApiClient;
  // what useApi() answers on the page of a request
  pageApi?: (req: Request) => PageApi;
  // borgo dev: this is the page drawn once more, to be compared
  again?: () => boolean;
  // what a component that is drawn in place may ask, of its page's visitor
  permissionsFor?: (req: Request) => GivenPermissions;
  // the origin the app declares, if it does
  origin?: string | null;
  // what a part of a kept page that failed is told to, beside the log
  report?: (error: unknown, req: Request) => void;
  // which build this is, on a page the front keeps for its next requests
  build?: string;
  log?: (line: string) => void;
  // for a test: BORGO_KEEP_BYTES, the entries, how long a fill may take
  bytes?: number;
  entries?: number;
  fillMs?: number;
  // and BORGO_MAX_RENDERS, which says how many fills run at once
  renders?: number;
};

// One request, from the moment it is answered. The render that draws its page
// is given it as its owner, and says so: the async context is not taken at its
// word for whose page a component stands in
type Asking = {
  // its own async context
  home: <R>(run: () => R) => R;
  // a part of it was drawn in another's
  astray: boolean;
  resumed(): void;
  req: Request;
  route: Route | null;
  client: ((type: unknown) => boolean) | null;
  shared: boolean;
  // a component of a shared render that was not kept, and why
  unkept: string | null;
  // of the copies in a shared render: what they are made from, and until when
  // the first of them is good. Absent where there is none
  tags?: Set<string>;
  until?: number;
  facts?: Facts;
  // the live components a shared render met, and where they stand
  places?: LivePlaces;
  // the first thing the rest of that page asked about a visitor, who is nobody there
  read?: string;
  // the parts of a kept page are drawn, for the visitor of this request
  parts?: boolean;
  // a live component was met, wherever it was drawn; and none was, on a page that needs one
  live?: boolean;
  noLive?: boolean;
  // why a page is no file of borgo export's
  unexported?: string;
};
type Owner = Asking | Watching;
// one fill, and everybody who waits for it
type Flight = {
  tenant: string;
  drawn: Promise<Copy | NotKept>;
  // what was purged since it began
  purges: Purge[];
  // its place among the fills that run
  place: Place | null;
};
// All that is known of a request, and the one thing a key is made of. What a
// fill sends its api, and what its component is given, is made of this too, and
// never of the request itself
type Facts = {
  // what the front calls the tenant and the page for as long as the request is
  // open: a name for what the key says already, and another at each request
  names: { tenant: string | null; page: string | null };
  cookie: string | null;
  // read anew for each fill: what one component writes on them no other reads
  theirs: () => { session: unknown; locals: unknown };
  tenant: readonly string[] | undefined;
  siteId: string | undefined;
  site: Site | null;
  language: string | null;
  look: { theme: NonNullable<LoaderContext["theme"]>; axes: Record<string, string> } | null;
  visitor: string;
};
// the answers to what `can` asks, and whether anybody is signed in
type Answers = { said: Map<string, boolean>; session: boolean };
const question = (action: unknown, resource: unknown) => JSON.stringify([String(action), resource === undefined ? "" : String(resource)]);

// not a refusal: something this version does not keep. The component is drawn in its place, and that is said once
class NotKept extends Error {}
// one that came to nothing by no fault of the component's: it is drawn in place this once, and may be kept the next
class Gone extends Error {
  // `again`: whether the next who asks may well have it, or is drawn it in place for a while
  constructor(message: string, readonly again = true) {
    super(message);
  }
}
// no place for it among the fills that run: each who waited draws it in place
class Full extends Gone {
  constructor() {
    super("as many as may be are being drawn, and as many wait");
  }
}

export type KeepServer = {
  around(answer: (req: Request) => Promise<Response>): (req: Request) => Promise<Response>;
  /** The page of the request in hand, and what the render that draws it is given as its `owner`. */
  page(route: Route, client?: { has(type: object): boolean }): object | undefined;
  /** The scope of the fill that is asking, if one is. */
  permissions(): PermissionScope | undefined;
  /** A request's can is asked, and answers. In a fill the copy is not kept, and it is asked out of it: what this returns runs it. */
  questioned(asked: string): <R>(ask: () => R) => R;
  /** What a shared render says of the components in it. */
  seal(headers: Headers): void;
  /** Whether the app has a live component: the shared render of a page is then told what it reads of a visitor. */
  readonly watches: boolean;
  /** What is said on the calls of that render: they are watched as a fill's are. */
  readonly asFill: Record<string, string>;
  /** The rest of the page a shared render draws read this of its visitor, and has none. */
  read(req: Request, what: string): void;
  /** The same, of what an api route that answered it says it read. */
  heard(req: Request, call: string, res: Response): void;
  /** Written in front of the scripts at the end of a page the front may keep with live parts. */
  ending(end: PageEnd): string;
  /** The page as the front keeps it with its live parts; null where it has none, or is not to be kept. */
  frame(html: string, guarded: boolean, lines?: boolean): { head: string; html: string } | null;
  /** What the front asks for, or null for what is no question of its. */
  asked(text: string): (LiveAsk & { build: string }) | null;
  /** One part of a kept page, for the visitor of the request in hand. */
  part(part: LivePart, n: number, around: (element: Element) => Node, nonce: string, lines?: PartLines): Promise<DrawnPart>;
};
// what an api route may read for a page whose copy is one for each language and theme
const PAGES_OWN = new Set(["-", "language", "theme"]);

const where = (kept: Pick<Kept, "name" | "file">) => `<${kept.name}>${kept.file ? ` (${kept.file})` : ""}`;

export function keepServer(slot: KeepSlot, wiring: KeepWiring): KeepServer {
  const { React, dev, render, languages } = wiring;
  const log = wiring.log ?? ((line: string) => console.error(line));
  const engineNow = () => wiring.renderer.engine?.() ?? null;
  const ready = async () => void (await wiring.renderer.state?.());
  const h = React.createElement as (type: unknown, props: unknown, ...children: unknown[]) => Element;
  const asking = new RequestStore<Asking>();
  // ...and by its request, for what is told of it: an answer it asked for may come to it in another's
  const asks = new WeakMap<Request, Asking>();
  if (!wiring.asked) {
    const one = slot.declared.values().next().value;
    throw new Error(`borgo-framework/keep is imported${one ? ` and keeps ${where(one)}` : ""}: it is for the server pages of BORGO_ENGINE=2, which is not set [BORGO_E4211]`);
  }
  const saidOnce = new Set<string>();
  const once = (key: string, line: string) => {
    if (saidOnce.has(key) || saidOnce.size >= 2048) return;
    saidOnce.add(key);
    log(line);
  };
  const refusedUntil = new Map<string, number>();

  const factsOf = (at: Asking): Facts => {
    if (at.facts) return at.facts;
    const { req } = at;
    const tenant = wiring.tenantOf?.(req);
    const [siteId, site] = [wiring.siteId?.(req), wiring.siteFor(req)];
    if (siteId !== undefined && site?.id !== siteId) throw new KeepRefusal("site", `the request is for the site ${siteId} and its page for ${site?.id ?? "none"}`, "only the front may ask the render service");
    const cookie = req.headers.get("cookie");
    // the whole of what the fill is given of the visitor, hashed: no cookie sits in the store
    const visitor = new Bun.CryptoHasher("sha256")
      .update(JSON.stringify([cookie, req.headers.get(SESSION_HEADER), req.headers.get(LOCALS_HEADER)]))
      .digest("base64url");
    const named = req.headers.get(TENANT_HEADER);
    return (at.facts = {
      names: { tenant: named && tenantName(named), page: req.headers.get(PAGE_HEADER) },
      cookie,
      theirs: () => ({ session: sessionFrom(req, render), locals: localsFrom(req, render) }),
      tenant: tenant ? [tenant.tenant.id, tenant.tenant.origin, tenant.stamp] : undefined,
      siteId,
      site,
      language: at.route && languages ? pageLanguage(languages, req, at.route, render) : null,
      look: wiring.look?.(req) ?? null,
      visitor,
    });
  };

  // --- a fill ----------------------------------------------------------------

  class Fill implements Watching {
    refusal: KeepRefusal | null = null;
    // a part of it failed under a Suspense, which drew its fallback
    failed = false;
    // what it holds and this version does not keep: said first, so that no Suspense around it hides it
    unkeepable: string | null = null;
    // what is drawn anew on each page, in the order it was met: `hole` says what stands for it in the html
    holes: Hole[] = [];
    islands = 0;
    // their rows, and the word that stands for the key of the page
    readonly told = new PageIslands(() => crypto.randomUUID().replaceAll("-", ""));
    readonly token = `k${crypto.randomUUID().replaceAll("-", "")}`;
    hole = (one: Hole): string => `<!--${this.token}h${this.holes.push(one) - 1}-->`;
    notKept(why: string): NotKept {
      this.unkeepable ??= why;
      return new NotKept(why);
    }
    gone: string | null = null;
    // its drawing ended, or was given up on: whatever of it still runs, or was
    // kept by somebody, is nobody's. Not when its visitor leaves: the drawing
    // goes on, for the copy and for those who wait for it
    over = false;
    // can, canEach and denied, of what it declares and nothing else
    mine = permissionsOf((asked) => {
      questioned(asked, this);
      if (fillAmbient() !== this) permissionSlot().current?.()?.heard();
      return this.scope;
    });
    renders = false;
    // what the page did not provide, and would have been refused if it had
    contexts = new Set<object>();
    stores = new Set<AsyncLocalStorage<unknown>>();
    // of the component, and of those inside it
    tags: Set<string>;
    seconds = Infinity;
    readonly given: Record<string, unknown>;
    readonly scope: PermissionScope;
    private readonly ours: Set<string>;
    constructor(
      readonly kept: Kept,
      readonly at: Asking,
      readonly facts: Facts,
      readonly answers: Answers | null,
      // the page the component stands in: what is provided there is refused here
      private readonly above: Around["ctx"] | undefined,
      private readonly outside: <R>(run: () => R) => R,
      props: object,
    ) {
      this.tags = new Set(facts.siteId ? [`site:${facts.siteId}`] : []);
      this.holds(kept, props);
      this.ours = new Set([wiring.api, wiring.origin, facts.site?.origin, pageAddress(at.req, render).href].flatMap((one) => (one ? [new URL(one).origin] : [])));
      this.scope = this.permissions();
      this.given = this.context();
    }

    // recorded first: a catch, or a `?? "nobody"`, does not hide it
    refuse(door: string, message: string, fix: string): KeepRefusal {
      return this.record(new KeepRefusal(door, message, fix));
    }
    record(refusal: KeepRefusal): KeepRefusal {
      this.refusal ??= refusal;
      return refusal;
    }

    // the tags and the time of a component in it are its own as well
    holds(kept: Kept, props: object): void {
      const { tags, revalidate } = kept.options;
      const list = typeof tags === "function" ? tags(props) : (tags ?? []);
      if (!areTags(list)) throw this.refuse("tags", "has tags that are not a list of names", "return an array of strings");
      // composed, as a page's are, and as written: go compares bytes, and is given the tag as the app's Go writes it
      for (const tag of list) this.tags.add(tag.trim().normalize("NFC")).add(tag.trim());
      if (revalidate !== "manual") this.seconds = Math.min(this.seconds, revalidate);
    }

    store(store: AsyncLocalStorage<unknown>, nothing: unknown): void {
      if (this.stores.has(store)) return;
      if (this.outside(() => rawStore(store)) !== nothing) this.record(asyncContext());
      else this.stores.add(store);
    }
    escaped(): void {
      this.record(asyncContext());
    }
    apart(): void {
      this.refuse("render", "read an async context (AsyncLocalStorage), or called fetch, in a render it started itself, where it cannot be told whose they are", "do it before that render, and pass it the answer");
    }
    // a part that waited is taken up in this fill, or in nothing that may be kept
    resumed(): void {
      if (fillAmbient() !== this) this.refuse("resumed", "waited for something that another request settled, and went on in that one's async context", "wait for a promise of its own");
    }

    // a React context read with no provider inside the component
    bare = (context: object): void => {
      const borgo = csrfRuntime();

      if (context === borgo?.context || context === borgo?.read) {
        throw this.refuse("csrf", "draws a form token (<CsrfField />), and a token is one visitor's", "draw the form outside of it");
      }
      if (this.contexts.has(context)) return;
      if (!provides(this.above, context)) return void this.contexts.add(context);
      throw this.record(contextAbove(context));
    };

    undeclared(what: string, per: "visitor" | "language" | "theme"): KeepRefusal {
      return this.record(undeclared(what, per));
    }

    sends(input: unknown, init: RequestInit | undefined): ((res: Response) => void) | null {
      let url: URL;
      try {
        url = new URL(typeof input === "object" && input !== null && "url" in input ? (input as Request).url : String(input));
      } catch {
        return null;
      }
      if (!this.ours.has(url.origin)) return null;
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      const cookie = headers.get("cookie");
      const theirs = this.kept.per.has("visitor") && cookie === this.facts.cookie;
      if (headers.has("authorization") || (cookie !== null && !theirs)) {
        throw this.refuse("credentials", `called ${url.pathname} of this app with a Cookie or an Authorization header written by hand`, "call it with the api it is given");
      }
      const watched = url.origin === new URL(wiring.api).origin;
      // a Go function called by its name (go-call.ts) is given its arguments
      // and no request: it has no visitor to read, and marks nothing
      if (watched && url.pathname.startsWith("/__borgo/export/")) return null;
      return (res) => this.judge(res, `${init?.method ?? "GET"} ${url.pathname}`, watched, headers.has(TENANT_HEADER));
    }

    // What an answer of the app's own api says of itself: Go marks what its
    // handler read, and an answer that is one visitor's says so
    judge(res: Response, call: string, watched: boolean, named: boolean): void {
      const visitor = this.kept.per.has("visitor");
      // the front no longer knows the name it called the tenant by: that request is over
      if (res.status === 421 && watched && named && !res.headers.has(READ_HEADER)) {
        this.gone = "the visitor it was drawn for left";
        throw new Gone(this.gone);
      }
      const through = (what: string) => `${what} through ${call}`;
      if (res.headers.has("set-cookie")) throw this.refuse("set-cookie", `was answered with a cookie by ${call}, and a copy would lose it`, "call that route from the loader or the guard");
      // (an answer of the public port is a stranger's: nobody is said in it, and nothing marks it)
      for (const one of res.headers.get(READ_HEADER)?.split(",") ?? (watched ? ["?"] : [])) {
        if (one === "session") {
          if (!visitor) throw this.undeclared(through("the session"), "visitor");
        } else if (one === "language") {
          if (!this.kept.per.has("language") && languages) throw this.undeclared(through("the language"), "language");
        } else if (one === "country" || one === "address") {
          throw this.refuse(one, `read the visitor's ${one} ${through("").trim()}`, "pass it as a prop, from the loader");
        } else if (one.startsWith("permission:")) {
          const asked = question(...(JSON.parse(decodeURIComponent(one.slice("permission:".length))) as [string, string]));
          if (!visitor || !this.answers?.said.has(asked)) {
            throw this.refuse("permission", `asked the permission ${asked} ${through("").trim()}, and does not declare it`, `per: ["visitor"] and can: [${asked}]`);
          }
        } else if (one !== "-") {
          throw this.refuse("unwatched", `was answered by ${call}, and nobody can say what that read`, "answer it with less than 8 MiB, from this app's api and of the same version of borgo");
        }
      }
      if (visitor) return;
      const says = (name: string, word: RegExp) => word.test(res.headers.get(name) ?? "");
      if (res.headers.has(PRIVATE_RENDER_HEADER) || says("cache-control", /(^|[\s,])(private|no-store)\b/i) || says("vary", /(^|[\s,])(cookie|authorization|\*)/i)) {
        throw this.refuse("private", `was answered by ${call} with what is one visitor's (Cache-Control: private or no-store, or Vary)`, `per: ["visitor"], or a handler whose answer is everybody's`);
      }
    }

    private permissions(): PermissionScope {
      const nothing = () => {};
      return {
        ask: async (action, resources): Promise<PermissionAnswer> => {
          if (this.over) {
            once(`${this.kept.name}\nover`, `borgo: ${where(this.kept)}: its can was asked after it was drawn, and answers no: it is for the component alone`);
            return { allowed: resources.map(() => false), session: false };
          }
          const allowed = resources.map((resource) => {
            const answer = this.answers?.said.get(question(action, resource));
            if (answer === undefined) throw this.refuse("permission", `asked the permission ${question(action, resource)}, and does not declare it`, `can: [${resource === undefined ? JSON.stringify(action) : question(action, resource)}]`);
            return answer;
          });
          return { allowed, session: this.answers?.session ?? false };
        },
        changed: nothing,
        sending: () => nothing,
        exported: () => nothing,
        heard: nothing,
        late: nothing,
        broke: nothing,
        broken: () => undefined,
        seal: nothing,
      };
    }

    // what the component is handed. Anything else of a request answers by refusing
    private context(): Record<string, unknown> {
      const { kept, facts } = this;
      const visitor = kept.per.has("visitor");
      const headers: Record<string, string> = { ...wiring.apiDefaults, [FILL_HEADER]: [...kept.per].join(",") || "-", [PAGE_HEADER]: (visitor && facts.names.page) || "-" };
      if (facts.tenant && facts.names.tenant) headers[TENANT_HEADER] = facts.names.tenant;
      if (facts.siteId) headers[SITE_HEADER] = facts.siteId;
      if (kept.per.has("language") && facts.language) headers[LANGUAGE_HEADER] = facts.language;
      const given: Record<string, unknown> = {
        api: allowed(this.at, requestApiClient(wiring.api, headers, visitor ? facts.cookie : null, undefined, wiring.retries, (method, res) => this.judge(res, `${method} ${new URL(res.url || wiring.api).pathname}`, true, !!facts.tenant))),
        once: onceFor(),
        ...placeFact(facts.site),
        ...this.mine,
      };
      const never = (name: string, door: string, refusal: () => KeepRefusal) =>
        Object.defineProperty(given, name, {
          get: () => {
            throw refusal();
          },
        });
      for (const name of ["request", "params", "guarded", "country", "apiUrl"] as const) {
        never(name, name, () => this.refuse(name, `read ${name} of its context, which a kept component has not`, name === "apiUrl" ? "call the api it is given" : "pass what it needs of it as a prop"));
      }
      if (visitor) Object.assign(given, facts.theirs());
      else for (const name of ["session", "locals"]) never(name, name, () => this.undeclared(`the ${name}`, "visitor"));
      if (!languages) given.t = createTranslator("en", {});
      else if (kept.per.has("language")) Object.assign(given, { lang: facts.language ?? undefined, t: serverTranslator(languages, facts.language!) });
      else for (const name of ["lang", "t"]) never(name, name, () => this.undeclared("the language", "language"));
      if (facts.look) {
        if (kept.per.has("theme")) given.theme = facts.look.theme;
        else never("theme", "theme", () => this.undeclared("the theme", "theme"));
      }
      return given;
    }

    // what it is drawn in: the providers of what it declared, and no other
    element(props: object): unknown {
      const { kept, facts } = this;
      let node: Node = h(named(kept, () => kept.draw(props, this.given)), null);
      if (kept.per.has("language") && facts.language) node = withI18n(node, pagePayload(languages!, facts.language, {}, {})) as Node;
      if (kept.per.has("theme") && facts.look) node = withTheme(node, facts.look.theme, facts.look.axes) as Node;
      return withPermissions(withSite(withApi(node, { client: () => this.given.api as ApiClient, over: () => this.over }), facts.site), this.mine);
    }

    // What it is told of its islands, which is the document's to know: how many
    // there are of React, whose html is whole but for its ids and the key, with
    // the row of each, and each one of another framework, which its document gives a key and a stylesheet
    watched(element: unknown): unknown {
      const watch: IslandWatch = () => void this.islands++;
      watch.react = this.told;
      watch.adapter = { key: null, next: (place) => this.told.next(place), mine: () => void this.islands--, drawn: () => true, row: () => {} };
      watch.held = (island) => {
        if (island.failed) throw this.notKept("the server half of an <Island> in it failed");
        return h(Island, { island, missed: () => this.notKept("an <Island> of another framework stands inside one of React's") });
      };
      return withIslandWatch(element as Node, watch);
    }
  }

  const undeclared = (what: string, per: "visitor" | "language" | "theme") =>
    new KeepRefusal(per, `read ${what}, and does not declare it`, per === "visitor" ? `per: ["visitor"] if it differs for each visitor, or a handler that does not ask who is there` : `per: ["${per}"]`);
  const asyncContext = () =>
    new KeepRefusal("async context", "read an async context (AsyncLocalStorage) that holds a value of the request", "pass what it needs as a prop, or ignoreContext(storage) for one that says nothing of the visitor");
  const contextAbove = (context: object): KeepRefusal => {
    const borgo = csrfRuntime();
    if (context === borgo?.i18n) return undeclared("the language", "language");
    if (context === borgo?.theme) return undeclared("the theme", "theme");
    const name = (context as { displayName?: unknown }).displayName;
    return new KeepRefusal("context", `read ${typeof name === "string" && name ? `the React context ${name}` : "a React context"} the page provides around it`, "pass what it needs as a prop, or put the provider inside it");
  };
  const named = (kept: Kept, draw: () => Node) => Object.defineProperty(draw, "name", { value: `keep(${kept.name})` });
  const provides = (list: Around["ctx"] | undefined, context: object) => {
    for (let one = list ?? null; one; one = one.parent) if (one.context === context) return true;
    return false;
  };

  // --- drawing it ------------------------------------------------------------

  // borgo export: what a component is handed asks as useApi() does, of a page that said it may be asked for
  const allowed = (at: Asking, api: ApiClient): ApiClient =>
    ((route: string, ...options: unknown[]) => {
      const ask = () => (api as unknown as (route: string, ...options: unknown[]) => Promise<unknown>)(route, ...options);
      const ready = wiring.pageApi?.(at.req).ready?.();
      return ready ? ready.then(ask) : ask();
    }) as unknown as ApiClient;

  // all that the visitor of a page has, for a component that is not kept
  const theirs = (at: Asking, heard?: (call: string, res: Response) => void) => {
    const { req } = at;
    const facts = factsOf(at);
    return {
      api: allowed(at, wiring.apiFor(req, undefined, heard)),
      once: onceFor(),
      session: sessionFrom(req, render),
      locals: localsFrom(req, render),
      country: countryFrom(req, render),
      ...(facts.language ? { lang: facts.language } : {}),
      t: facts.language ? serverTranslator(languages!, facts.language) : createTranslator("en", {}),
      ...(facts.look ? { theme: facts.look.theme } : {}),
      ...placeFact(facts.site),
      ...(wiring.permissionsFor ?? nobodysPermissions)(req),
    };
  };

  // what useApi() answers in one of those: the client it is handed
  const withTheirs = (element: Element, at: Asking, context: { api: ApiClient }) => withApi(element, { over: () => at.req.signal.aborted, ...wiring.pageApi?.(at.req), reader: undefined, waiting: undefined, client: () => context.api }) as Element;

  // the component as any other of the page, with the visitor's own context
  const inPlace = (kept: Kept, props: object, at: Asking): Element => {
    const context = theirs(at);
    const draw = () => kept.draw(props, context);
    return withTheirs(h(named(kept, at.astray ? () => at.home(draw) : draw), null), at, context);
  };

  const rest = (key: string) => {
    if (refusedUntil.size >= REFUSED_MOST) refusedUntil.delete(refusedUntil.keys().next().value!);
    refusedUntil.set(key, Date.now() + REFUSED_FOR);
  };
  const refused = (kept: Kept, props: object, at: Asking, refusal: KeepRefusal, key?: string): Element => {
    const line = `${where(kept)}: ${refusal.message}`;
    if (dev) throw new Error(`${line}, so its output is not kept. Fix: ${refusal.fix} [BORGO_E4210]`);
    once(`${kept.name}\n${refusal.door}`, `borgo: ${line}, so its output is not kept and it is drawn for each request. Fix: ${refusal.fix} [BORGO_E4210]`);
    if (key !== undefined) rest(key);
    at.unkept ??= `${kept.name} ${refusal.message}`;
    return inPlace(kept, props, at);
  };

  // (nobody looked at what it reads here, so a page kept for everybody is not kept with it)
  const notKept = (kept: Kept, props: object, at: Asking, why: string | null, key?: string): Element => {
    if (key !== undefined) rest(key);
    at.unkept ??= `${kept.name} was not kept: ${why ?? "react-dom/server drew the page"}`;
    if (why) once(`${kept.name}\n${why}`, `borgo: ${where(kept)} is drawn for each request, and not kept: ${why}`);
    return inPlace(kept, props, at);
  };

  const collected = async (engine: Engine, out: ReturnType<Engine["renderToHtml"]>): Promise<string> => {
    if (typeof out === "string") return out;
    const { shell, rest } = await out;
    let html = shell;
    for await (const part of rest) html += part;
    return html;
  };

  // the fills that are being drawn
  const drawn = new Set<Fill>();

  // The can of a request, or of another fill, is asked while a fill runs: it
  // was put in a variable, or it is a callback of another page's, a batch's,
  // that this one runs. Nobody can tell which, so the copy is not kept, for the
  // answer may be in it, and whoever holds the can is answered. That is written
  // on the fill before anything is asked, and nothing takes it away. No fill is
  // marked by what runs outside of it: a visitor could keep the cache empty
  const questioned = (asked: string, self?: Fill): (<R>(ask: () => R) => R) => {
    const fill = (fillAmbient() ?? drawing.fill?.()) as Fill | undefined;
    if (!fill || fill === self) return (ask) => ask();
    fill.refuse("permission", `asked ${asked} with a can it was not given, which answers about one visitor, or ran the callback of a page that did`, "take can from what the component is given, and declare the action in can. If it runs what other pages wait for, a batch, that is no mistake, and a later drawing is kept");
    return outOfFill;
  };

  // where an island of another framework stands in a fill. It is a hole and is not drawn, but in an island of React's,
  // where the renderer asks for none
  const Island = ({ missed }: { island: Extract<Hole, { island: unknown }>["island"]; missed: () => NotKept }) => raise(missed());
  // on a page: a copy that holds islands. The page counts those of React and is told their rows; and what stands for an
  // id has the number of this drawing, for a skeleton and its content may hold one copy in one place
  const Copied = ({ engine, copy, id }: { engine: Engine; copy: Copy; id: string }) => {
    const watch = React.useContext(csrfRuntime()!.island) as IslandWatch | null;
    for (let i = 0; i < copy.islands; i++) watch?.();
    const own = watch?.react?.next(id) ?? id;
    const { told } = copy;
    if (told) watch?.react?.copied?.(told.rows, (said) => said.replaceAll(copy.token, own));
    const key = watch?.react?.key;
    // (a page that hydrates whole has no key, and its markers none)
    return pieces(engine, copy, own, (html) => (told ? (key ? html.replaceAll(told.key, key) : html.replaceAll(` data-borgo-key="${told.key}"`, "")) : html)) as Node;
  };
  const pieces = (engine: Engine, copy: Copy, id: string, text: (html: string) => string = (html) => html): Element =>
    h(
      React.Fragment,
      null,
      h(engine.RawHtml, { html: text(copy.html[0]!.join(id)) }),
      ...copy.holes.flatMap((hole, i) => [
        h(engine.Placed, { fmt: hole.fmt, node: "island" in hole ? h(Put, { island: hole.island, token: copy.token, id }) : h(hole.type, JSON.parse(hole.props)) }),
        h(engine.RawHtml, { html: text(copy.html[i + 1]!.join(id)) }),
      ]),
    );
  // an island of another framework in it
  const Put = ({ island, token, id }: { island: Extract<Hole, { island: unknown }>["island"]; token: string; id: string }) => {
    const watch = React.useContext(csrfRuntime()!.island) as IslandWatch | null;
    watch?.();
    watch?.adapter?.mine();
    return island.put(watch, (said) => said.replaceAll(token, id)) as Node;
  };

  // What of a fill is drawn again on every page it stands in, for the page is
  // who hydrates it: a client component, with the props the fill gave it, and
  // an island of another framework. Only what is known to come out the same as
  // if it were drawn there; anything else, and the component is drawn in place
  const drawnAnew = (fill: Fill, client: Asking["client"]) => (type: unknown, props: Record<string, unknown>, fmt: object, waits: boolean, plain: boolean): string | null => {
    if (type === OnlyIfDrawn) throw fill.notKept("it holds an <OnlyIfDrawn>");
    if (type === Island) return plain ? fill.hole({ island: (props as Parameters<typeof Island>[0]).island, fmt }) : raise(fill.notKept("it holds an <Island> inside a <select>"));
    if (type === null || (typeof type !== "function" && typeof type !== "object") || !client?.(type)) return null;
    const { displayName, name } = type as { displayName?: unknown; name?: unknown };
    const called = `the client component ${[displayName, name].find((one) => typeof one === "string" && one) ?? "it holds"}`;
    if (waits) throw fill.notKept(`${called} stands inside a <Suspense> of it`);
    if (!plain) throw fill.notKept(`${called} stands inside a <select> or the head`);
    if (Object.values(props).some((value) => holdsElement(value))) throw fill.notKept(`${called} is given server children`);
    try {
      return fill.hole({ type, props: carryProps(props, KEEP_COPY_BYTES), fmt });
    } catch (error) {
      if (error instanceof KeepRefusal) throw fill.notKept(`${called} is given what a copy cannot hold: ${error.message}`);
      throw error;
    }
  };
  const raise = (error: Error): never => {
    throw error;
  };
  const holdsElement = (value: unknown, deep = 0): boolean =>
    typeof value === "object" && value !== null && deep < 4 && ((value as { $$typeof?: unknown }).$$typeof !== undefined || (Array.isArray(value) && value.some((one) => holdsElement(one, deep + 1))));

  // The output, as the pieces between its holes and the places of its ids; or
  // why there is none. What it throws is the component's own error
  const filled = async (engine: Engine, fill: Fill, props: object, around: Around): Promise<Pick<Copy, "html" | "holes" | "islands" | "told" | "token"> | NotKept> => {
    // in every id the component makes, and in nothing else: nobody can know it
    const { token } = fill;
    const options = {
      noClient: true,
      owner: fill,
      at: around.fmt,
      identifierPrefix: token,
      bare: fill.bare,
      onError: () => void (fill.failed = true),
      layers: {
        ...wiring.layers(),
        plain: true,
        hole: drawnAnew(fill, fill.at.client),
      },
    };
    let html = "";
    try {
      // from a microtask, where no walk of the renderer has its contexts open
      drawn.add(fill);
      html = await Promise.resolve().then(() => inFill(fill, () => collected(engine, engine.renderToHtml(fill.watched(fill.element(props)), options))));
    } catch (error) {
      if (fill.refusal) throw fill.refusal;
      if (fill.gone) throw new Gone(fill.gone, !fill.renders);
      if (fill.unkeepable) return new NotKept(fill.unkeepable);
      if (error instanceof engine.Unsupported) return new NotKept(`the renderer does not take ${error.reason} in it`);
      throw error;
    } finally {
      drawn.delete(fill);
    }
    if (fill.refusal) throw fill.refusal;
    if (fill.gone) throw new Gone(fill.gone, !fill.renders);
    if (fill.unkeepable) return new NotKept(fill.unkeepable);
    if (fill.failed) return new NotKept("a part of it failed, and its fallback was drawn");
    // (and an island that was thrown away has no row)
    fill.told.see(Buffer.from(html));
    // (a hole is in the html where it was drawn, and the ones of a part that was drawn twice, or thrown away, are not)
    const pieces = html.split(new RegExp(`<!--${token}h(\\d+)-->`));
    return {
      html: pieces.filter((_, i) => i % 2 === 0).map((one) => one.split(token)),
      holes: pieces.filter((_, i) => i % 2 === 1).map((n) => fill.holes[Number(n)]!),
      islands: fill.islands,
      told: fill.told.state(),
      token,
    };
  };

  // borgo dev keeps nothing, whoever draws the page: the component is drawn
  // once as a fill for what it reads, and then in its place. Of the doors, a
  // React context is the one this does not see
  const tried = async (fill: Fill, props: object): Promise<void> => {
    try {
      await Promise.resolve().then(() =>
        inFill(fill, async () => new Response(await wiring.renderToReadableStream(fill.element(props), { onError: () => {} })).text()),
      );
    } catch {
      // its own error: it throws it again where it stands
    } finally {
      fill.over = true;
    }
    if (fill.refusal) throw fill.refusal;
  };

  const asked = async (kept: Kept, props: object): Promise<Answers> => {
    const { can } = kept.options;
    const list = typeof can === "function" ? can(props) : can!;
    const scope = permissionSlot().current?.();
    if (!scope) throw new KeepRefusal("permission", "declares a permission, and nobody is there to be asked about", "draw it in a page");
    const said = new Map<string, boolean>();
    let session = false;
    await Promise.all(
      list.map(async (one) => {
        const [action, resource] = (typeof one === "string" ? [one] : one) as [string, (string | number)?];
        const answer = await scope.ask(action, [resource]);
        if (answer.undecided) throw new KeepRefusal("undecided", `has no answer to the permission ${question(action, resource)}`, "see the line of the decision that failed");
        session ||= answer.session;
        said.set(question(action, resource), answer.allowed[0] === true);
      }),
    );
    return { said, session };
  };

  // --- the copies --------------------------------------------------------------

  const store = new KeepStore(wiring.bytes ?? envInt("BORGO_KEEP_BYTES", process.env.BORGO_KEEP_BYTES, `${KEEP_BYTES} bytes`) ?? KEEP_BYTES, wiring.entries);
  const flights = new Map<string, Flight>();
  const count = new PurgeCount(
    async (since) => {
      const res = await fetch(`${wiring.api}${PURGED_PATH}?since=${encodeURIComponent(since)}`, { headers: wiring.apiDefaults, signal: AbortSignal.timeout(2_000) });
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()) as { now: string; known: boolean; purges: Purge[] | null };
    },
    (purges) => {
      store.purge(purges);
      for (const flight of flights.values()) flight.purges.push(...purges);
    },
  );
  fetched.heard = (res) => {
    const said = res.headers.get(PURGED_HEADER);
    if (said && res.url.startsWith(`${wiring.api}/`)) count.hear(said);
  };
  const settled = (at: Asking) => count.settled(at.req.headers.get(PURGED_HEADER));

  const keyOf = (kept: Kept, props: string, at: Asking, around: Around | null, answers: Answers | null): string => {
    const { per } = kept;
    const facts = factsOf(at);
    return keepKey({
      name: kept.name,
      tenants: wiring.tenantOf !== null,
      tenant: facts.tenant,
      sites: wiring.siteId !== null,
      site: facts.siteId,
      language: per.has("language") ? facts.language : null,
      theme: per.has("theme") && facts.look ? JSON.stringify([facts.look.theme, facts.look.axes]) : null,
      visitor: per.has("visitor") ? facts.visitor : null,
      can: answers ? JSON.stringify([[...answers.said].sort(([a], [b]) => (a < b ? -1 : 1)), answers.session]) : null,
      form: around ? `${around.fmt.mode}.${around.fmt.scope}` : "",
      props,
    });
  };

  // A copy, on the page of whoever asks. What it asked for when it was drawn,
  // and nobody provided, may be provided here: then it is refused here as well
  const used = (engine: Engine, copy: Copy, at: Asking, around: Around, outside: <R>(run: () => R) => R, id: string): Element | KeepRefusal => {
    for (const context of copy.contexts) if (provides(around.ctx, context)) return contextAbove(context);
    for (const one of copy.stores as ReadonlySet<AsyncLocalStorage<unknown>>) if (outside(() => rawStore(one)) !== nothingIn(one)) return asyncContext();
    if (at.shared) {
      at.until = Math.min(at.until ?? Infinity, copy.until);
      for (const tag of copy.tags) (at.tags ??= new Set()).add(tag);
    }
    const [first] = copy.html;
    if (copy.html.length === 1 && copy.islands === 0) return h(engine.RawHtml, { html: first!.join(id) });
    return copy.islands || copy.holes.some((hole) => "island" in hole) ? h(Copied, { engine, copy, id }) : pieces(engine, copy, id);
  };

  // a copy that is there and good, without waiting for anything. Null for
  // every other case, which start() tells apart
  const hit = (engine: Engine, kept: Kept, given: object, at: Asking, around: Around, id: string): Element | null => {
    if (store.size === 0 || kept.options.can || (at.shared && kept.per.has("visitor")) || settled(at) !== true) return null;
    let key: string;
    try {
      key = keyOf(kept, encodeProps(given), at, around, null);
    } catch {
      return null;
    }
    const copy = refusedUntil.has(key) ? undefined : store.get(key);
    if (!copy || copy.until <= Date.now()) return null;
    const drawn = used(engine, copy, at, around, (run) => run(), id);
    return drawn instanceof KeepRefusal ? null : drawn;
  };

  // one fill, which ends: the copy, or why there is none
  const drawOnce = async (engine: Engine, fill: Fill, props: object, around: Around): Promise<Copy | NotKept> => {
    const { kept, facts } = fill;
    const began = Date.now();
    const most = wiring.fillMs ?? FILL_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${where(kept)} was not drawn within ${most / 1000} seconds`)), most);
    });
    try {
      const out = await Promise.race([filled(engine, fill, props, around), late]);
      if (out instanceof NotKept) return out;
      return { ...out, tenant: facts.tenant?.[0] ?? "", name: kept.name, tags: [...fill.tags], until: began + fill.seconds * 1000, contexts: fill.contexts, stores: fill.stores };
    } finally {
      clearTimeout(timer);
      fill.over = true;
    }
  };
  // How many of them run at once: they outlive their visitors, and are no request the front counts
  const places = new FillPlaces(wiring.renders ?? envInt("BORGO_MAX_RENDERS", process.env.BORGO_MAX_RENDERS, String(MOST_FILLS)) ?? MOST_FILLS);
  const clientOf = (at: Asking) => at.req.headers.get(CLIENT_HEADER) ?? "";
  // (not those of a page kept for everybody: its render is the front's, which counts it to its end, and it would not be kept without them)
  const placeFor = (at: Asking): Place | null => {
    if (at.shared) return null;
    const place = places.enter(clientOf(at), at.req.signal);
    if (!place) throw new Full();
    return place;
  };
  const drawPlaced = async (place: Place | null, engine: Engine, fill: Fill, props: object, around: Around): Promise<Copy | NotKept> => {
    if (place && place.got !== true && !(await place.got)) throw new Full();
    try {
      return await drawOnce(engine, fill, props, around);
    } finally {
      place?.release();
    }
  };
  const begin = (key: string, engine: Engine, fill: Fill, props: object, around: Around, place: Place | null): Flight => {
    const flight: Flight = { tenant: fill.facts.tenant?.[0] ?? "", purges: [], place, drawn: drawPlaced(place, engine, fill, props, around) };
    flight.drawn = flight.drawn
      .then((copy) => {
        // what was purged while it was drawn is given to those who asked before, and to nobody after
        if (!(copy instanceof NotKept) && flights.get(key) === flight && !purgedBy(flight.purges)(copy)) store.set(key, copy);
        return copy;
      })
      .finally(() => {
        if (flights.get(key) === flight) flights.delete(key);
      });
    flights.set(key, flight);
    return flight;
  };

  // an old copy was given: the next visitor's is drawn now, for nobody who waits
  const renew = (key: string, old: Copy, engine: Engine, fill: Fill, props: object, at: Asking, around: Around): void => {
    const { kept } = fill;
    // (with no place for it now, the old copy is given and the next visitor asks again)
    const place = places.now(clientOf(at));
    if (!place) return;
    begin(key, engine, fill, props, around, place).drawn.then(
      (copy) => {
        if (!(copy instanceof NotKept)) return;
        store.delete(key);
        notKept(kept, props, at, copy.message, key);
      },
      (error) => {
        if (error instanceof KeepRefusal) {
          store.delete(key);
          refused(kept, props, at, error, key);
          return;
        }
        old.rest = Date.now() + REST_MS;
        once(`${kept.name}\nrenew`, `borgo: ${where(kept)} could not be drawn again, and its old copy is used: ${error instanceof Error ? error.message : error}`);
      },
    );
  };

  const start = async (kept: Kept, given: object, at: Asking, around: Around | null, outside: <R>(run: () => R) => R, id: string): Promise<Awaited<Node>> => {
    const { per } = kept;
    let key: string | undefined;
    try {
      const text = encodeProps(given);
      const props = decodeProps(text);
      const answers = kept.options.can ? await asked(kept, props) : null;
      const mayKeep = around !== null && (await settled(at));
      key = keyOf(kept, text, at, around, answers);
      // a page kept for everybody with a part that is one visitor's in it
      if (at.shared && (per.has("visitor") || answers)) {
        at.unkept ??= `${kept.name} is one visitor's (${per.has("visitor") ? 'per: ["visitor"]' : "can"})`;
        return inPlace(kept, given, at);
      }
      const until = refusedUntil.get(key);
      if (until !== undefined) {
        if (Date.now() < until) {
          at.unkept ??= `${kept.name} was refused a moment ago`;
          return inPlace(kept, given, at);
        }
        refusedUntil.delete(key);
      }
      const facts = factsOf(at);
      const fill = () => new Fill(kept, at, facts, answers, around?.ctx, outside, props);
      const engine = engineNow();
      if (!around || !engine) {
        await tried(fill(), props);
        return inPlace(kept, given, at);
      }
      const copy = mayKeep ? store.get(key) : undefined;
      let drawn: Copy | NotKept;
      if (copy && copy.until > Date.now()) drawn = copy;
      // the old copy while the next is drawn: never of what is one visitor's or
      // one tenant's, whose word is good for as long as the request, and never
      // for a page that is kept itself
      else if (copy && !at.shared && !facts.tenant && !per.has("visitor") && !answers) {
        drawn = copy;
        if (!flights.has(key) && Date.now() >= (copy.rest ?? 0)) renew(key, copy, engine, fill(), props, at, around);
      } else if (!mayKeep) drawn = await drawPlaced(placeFor(at), engine, fill(), props, around);
      else {
        // one that began before a purge is not for who comes after it
        const joined = (flight = flights.get(key!)) => (flight && !flight.purges.some(({ tenant }) => !tenant || tenant === flight.tenant) ? flight : null);
        let waited: Copy | NotKept | null = null;
        for (let flight = joined(); flight && !waited; flight = joined()) {
          flight.place?.join(clientOf(at), at.req.signal);
          waited = await flight.drawn.catch((error) => {
            if (error instanceof KeepRefusal || error instanceof Full || (error instanceof Gone && !error.again)) throw error;
            // whoever began it left: the first of those who wait begins another
            if (error instanceof Gone) return null;
            // not in its words: they may say something of the visitor who began it
            const { status } = error as { status?: unknown };
            throw Object.assign(new Error(`${where(kept)} failed in the request that was drawing it`), Number.isInteger(status) ? { status } : {});
          });
        }
        drawn = waited ?? (await begin(key, engine, fill(), props, around, placeFor(at)).drawn);
      }
      if (drawn instanceof NotKept) return notKept(kept, given, at, drawn.message, key);
      const element = used(engine, drawn, at, around, outside, id);
      // (the key is as good as it was for a page that provides nothing)
      return element instanceof KeepRefusal ? refused(kept, given, at, element) : element;
    } catch (error) {
      if (error instanceof KeepRefusal) return refused(kept, given, at, error, key);
      // its own visitor's: nothing was found out about the component
      if (error instanceof Gone) {
        if (!error.again && key !== undefined) rest(key);
        // it left the line with its visitor: there is nobody to draw it in its place for
        if (error instanceof Full && at.req.signal.aborted) throw at.req.signal.reason;
        at.unkept ??= `${kept.name}: ${error.message}`;
        return inPlace(kept, given, at);
      }
      throw error;
    }
  };

  // --- live components -----------------------------------------------------------

  const lives = liveParts({ lives: slot.lives, engine: engineNow, layers: wiring.layers, once, report: wiring.report ?? (() => {}) });
  const forLive = (at: Asking) => (one: Live, refused: (error: LiveRefusal) => LiveRefusal) =>
    theirs(at, (call, res) => {
      if (res.headers.has("set-cookie")) throw refused(cookieLost(one, call));
    });
  const liveInPlace = (one: Live, props: object, at: Asking): Element => {
    const refused = (error: LiveRefusal) => error;
    const context = forLive(at)(one, refused);
    const draw = () => drawLive(one, props, context, refused) as Node;
    return withTheirs(h(Object.defineProperty(at.astray ? () => at.home(draw) : draw, "name", { value: `live(${one.name})` }), null), at, context);
  };
  // what stands in its place on the kept page: drawn as a kept component is, so it is everybody's
  const fallbackOf = async (one: Live, n: number, at: Asking, engine: Engine, around: Around, outside: <R>(run: () => R) => R): Promise<string> => {
    const as: Kept = { name: one.name, file: one.file, options: { revalidate: "manual" }, per: new Set<"language" | "theme">(["language", "theme"]), draw: () => one.fallback };
    const fill = new Fill(as, at, factsOf(at), null, around.ctx, outside, {});
    const drawn = await drawOnce(engine, fill, {}, around);
    if (drawn instanceof NotKept) throw drawn;
    if (drawn.holes.length || drawn.islands) throw new NotKept("holds an island or a client component, which the part that replaces it would leave behind");
    at.until = Math.min(at.until ?? Infinity, drawn.until);
    for (const tag of drawn.tags) (at.tags ??= new Set()).add(tag);
    return drawn.html[0]!.join(`live${n}f`);
  };
  const livePlace = (one: Live, given: object, props: string, at: Asking, engine: Engine, around: Around, outside: <R>(run: () => R) => R): Element => {
    const places = (at.places ??= { token: `l${crypto.randomUUID().replaceAll("-", "")}`, parts: [], end: null });
    const n = places.parts.push({ name: one.name, props, mode: around.fmt.mode, scope: around.fmt.scope, above: namesAbove(around.ctx) }) - 1;
    const Place = async () => {
      try {
        const html = await fallbackOf(one, n, at, engine, around, outside);
        // (looked at as in a document, and written as the answer writes it)
        if (around.wire) return h(engine.Left, { fallback: one.fallback, told: (number: number) => void (places.parts[n]!.number = number) }) as Awaited<Node>;
        return h(engine.RawHtml, { html: `<!--${places.token}s${n}-->${html}<!--${places.token}e${n}-->` }) as Awaited<Node>;
      } catch (error) {
        const why = `the fallback of ${where(one)} ${error instanceof Error ? error.message : error}`;
        at.unkept ??= why;
        once(`live\n${one.name}\nfallback`, `borgo: ${why}, so the page it stands on is not kept [BORGO_E4215]`);
        return liveInPlace(one, given, at) as Awaited<Node>;
      }
    };
    return h(Place, null);
  };

  drawing.fill = () => {
    const owner = engineNow()?.drawing();
    return owner instanceof Fill ? owner : undefined;
  };
  // (while one that began a render is drawn, the others may be waiting for that same render)
  drawing.beside = (queued) => {
    if (queued || [...drawn].some((fill) => fill.renders)) for (const fill of drawn) fill.gone ??= "while it was drawn, a render that the app started itself read an async context (AsyncLocalStorage) that holds a value, and that render may be its own";
  };
  slot.host = {
    live(one, given) {
      const engine = engineNow();
      const around = engine?.around() ?? null;
      const owner = around && (engine!.drawing() as Owner | null);
      const outer = around ? (owner instanceof Fill ? owner : undefined) : (fillHere() as Fill | undefined);
      if (outer) throw outer.refuse("live", `holds <${one.name}>, a live component, which is drawn for each visitor`, "put it beside the kept component, on the page");
      const at = (owner as Asking | null) ?? asking.here();
      if (!at) throw new Error(`${where(one)}: ${lost() ?? "it is drawn outside a request [BORGO_E4211]"}`);
      if (asking.ambient() !== at) at.astray = true;
      at.live = true;
      const props = liveProps(given);
      if (props instanceof KeepRefusal && dev) throw new Error(`${where(one)}: ${props.message}. Fix: ${props.fix} [BORGO_E4215]`);
      if (!at.shared && at.req.headers.get(STRICT_RENDER_HEADER) === "1") {
        // (not thrown: a <Suspense> would take it for a part of the browser's, and the file would have its fallback)
        at.unexported ??= `${where(one)} is live, which is drawn for each visitor, and a file has nobody to ask: serve the page with borgo start [BORGO_E4215]`;
        return null;
      }
      const fine = typeof props === "string" ? decodeProps(props) : given;
      if (!at.shared || at.parts) return liveInPlace(one, fine, at);
      const why =
        props instanceof KeepRefusal ? props.message
        : !around || !engine ? "was drawn by react-dom/server"
        : lives.barred(one.name) ?? (!around.plain || around.fmt.mode === 4 || around.fmt.mode === 5 || around.fmt.scope & 1
          ? "stands inside a client component, the head, or an <svg>, <math>, <select> or <noscript>, where its fallback could not be replaced"
          : null);
      if (why === null) return livePlace(one, fine, props as string, at, engine!, around!, AsyncLocalStorage.snapshot() as <R>(run: () => R) => R);
      at.unkept ??= `${one.name}, which is live, ${why}`;
      if (around && !lives.barred(one.name)) once(`live\n${one.name}\n${why}`, `borgo: ${where(one)} ${why}. The page it stands on is drawn for each request, and not kept [BORGO_E4215]`);
      return liveInPlace(one, fine, at);
    },
    draw(kept, given) {
      // first: a hook tells whoever calls this outside a render that it is the
      // renderer's, and its value is where the component stands on this page
      const id = React.useId().replace(/[^A-Za-z0-9]/g, "");
      const engine = engineNow();
      const around = engine?.around() ?? null;
      const owner = around && (engine!.drawing() as Owner | null);
      if (around && !owner) throw new Error(`${where(kept)} is drawn by a render that is no page's of borgo's [BORGO_E4211]`);
      const outer = around ? (owner instanceof Fill ? owner : undefined) : (fillHere() as Fill | undefined);
      if (outer) {
        // inside another: part of that one's output, held to what that one declares
        try {
          const props = decodeProps(encodeProps(given));
          outer.holds(kept, props);
          return h(named(kept, () => kept.draw(props, outer.given)), null);
        } catch (error) {
          throw error instanceof KeepRefusal ? outer.refuse(error.door, `holds <${kept.name}>: ${error.message}`, error.fix) : error;
        }
      }
      const at = (owner as Asking | null) ?? asking.here();
      if (!at) throw new Error(`${where(kept)}: ${lost() ?? "it is drawn outside a request [BORGO_E4211]"}`);
      if (asking.ambient() !== at) at.astray = true;
      // borgo export: its api is no front's, and says nothing of what it read
      if (!render) return notKept(kept, given, at, null);
      if (at.astray) return notKept(kept, given, at, "the page waited for something that another request settled, and went on in that one's async context");
      // (a second drawing of the page looks at nothing again: second-drawing.ts)
      if (dev && wiring.again?.()) return inPlace(kept, given, at);
      if (dev) return start(kept, given, at, null, AsyncLocalStorage.snapshot() as <R>(run: () => R) => R, id);
      // react-dom draws this page: the renderer is loading, off, or handed it back
      if (!around) return notKept(kept, given, at, null);
      // What is kept is HTML, and an answer to a navigation holds none: the component is drawn into it as any other. An
      // answer that is kept asks for the copy first, for what it is made from and how long it is good - and whether it is
      if (around.wire && !at.shared) return inPlace(kept, given, at);
      if (around.wire && around.plain) return start(kept, given, at, around, AsyncLocalStorage.snapshot() as <R>(run: () => R) => R, id).then(() => inPlace(kept, given, at)) as unknown as Element;
      if (around && !around.plain) return notKept(kept, given, at, "it stands inside a client component, a <select> or the head");
      return (around && hit(engine!, kept, given, at, around, id)) ?? start(kept, given, at, around, AsyncLocalStorage.snapshot() as <R>(run: () => R) => R, id);
    },
  };

  return {
    around: (answer) => (req) => {
      const shared = req.headers.get(SHARED_RENDER_HEADER) === "1";
      const at: Asking = {
        req, route: null, client: null, shared, unkept: null, astray: false,
        home: (run) => run(),
        // told apart where a kept component is drawn: the rest of a page is not keep's
        resumed: () => {},
      };
      asks.set(req, at);
      // the copy everybody is served is not one of the first pages of a process, which react-dom draws
      return shared ? ready().then(() => asking.run(at, answer, req)) : asking.run(at, answer, req);
    },
    page(route, client) {
      const at = asking.here();
      if (!at) return undefined;
      at.home = AsyncLocalStorage.snapshot() as Asking["home"];
      at.route = route;
      at.client = client ? (type) => client.has(type as object) : null;
      // the language is the route's, and the page an error ends in is another
      at.facts = undefined;
      return at;
    },
    permissions: () => (fillHere() as Fill | undefined)?.scope,
    questioned,
    get watches() {
      return slot.lives.size > 0;
    },
    asFill: { [FILL_HEADER]: "language,theme" },
    read(req, what) {
      const at = asks.get(req);
      if (at?.shared) at.read ??= what;
    },
    heard(req, call, res) {
      const at = asks.get(req);
      if (!at?.shared) return;
      const read = (res.headers.get(READ_HEADER) ?? "what nobody can say").split(",").find((one) => !PAGES_OWN.has(one));
      const says = /(^|[\s,])(private|no-store)\b/i.test(res.headers.get("cache-control") ?? "") || /(^|[\s,])(cookie|authorization|\*)/i.test(res.headers.get("vary") ?? "");
      if (read) at.read ??= `${read.startsWith("permission:") ? "a permission" : read === "session" ? "the session" : read === "country" || read === "address" ? `the visitor's ${read}` : read}, through ${call}`;
      else if (says) at.read ??= `what ${call} says is one visitor's (Cache-Control: private or no-store, or Vary)`;
    },
    ending(end) {
      const at = asking.here();
      if (!at?.places) return "";
      at.places.end = end;
      return `<!--${at.places.token}z-->`;
    },
    frame(html, guarded, lines) {
      const at = asking.here();
      if (!at) return null;
      if (!at.places) {
        // (what a guard decides is kept for a page that was made for it, and says so by its live part)
        if (guarded && !at.live) {
          at.noLive = true;
          at.unkept = "a guard decides who sees the page, and it has no live component to be asked with";
        }
        return null;
      }
      if (at.read) {
        const name = at.places.parts[0]!.name;
        at.unkept ??= `${name} is live, so the rest of its page is everybody's, and that read ${at.read}`;
        once(`live\n${at.route?.file}\n${at.read}`, `borgo: pages/${at.route?.file} is not kept: <${name}> on it is live, so the rest of it is everybody's, and that read ${at.read}. Fix: read it in a live component [BORGO_E4215]`);
      }
      if (at.unkept) return null;
      const framed = lives[lines ? "lines" : "frame"](html, at.places, wiring.build ?? "", guarded);
      if (typeof framed !== "string") return framed;
      at.unkept = framed;
      return null;
    },
    asked: readLiveAsk,
    async part(part, n, around, nonce, lines) {
      const at = asking.here();
      if (!at) return { failed: true };
      at.parts = true;
      await ready();
      let context: ReturnType<typeof theirs> | undefined;
      const given = forLive(at);
      return lives.draw(part, n, { owner: at, req: at.req, client: at.client }, (one, refused) => (context = given(one, refused)), (element) => around(withTheirs(element, at, context!)), nonce, h, lines);
    },
    seal(headers) {
      const at = asking.here();
      if (!at) return;
      // the page is good for as long as the shortest of them, and is made from what they are
      const tags = encodeURIComponent(JSON.stringify([...(at.tags ?? [])]));
      if (tags.length > TAGS_BYTES) at.unkept ??= `its components have more than ${TAGS_BYTES} bytes of tags`;
      if (at.noLive) headers.set(NO_LIVE_HEADER, "1");
      if (at.unexported) headers.set(RENDER_ERRORED_HEADER, at.unexported.replace(/[^\x20-\x7e]/g, "?"));
      // a header's value is of visible characters
      if (at.unkept) headers.set(UNKEPT_HEADER, at.unkept.replace(/[^\x20-\x7e]/g, "?").slice(0, 300));
      else if (at.until !== undefined) headers.set(KEPT_HEADER, `${at.until === Infinity ? "-" : Math.max(0, Math.floor(at.until - Date.now()))};${tags}`);
    },
  };
}
