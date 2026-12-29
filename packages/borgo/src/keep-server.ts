// The server's half of borgo-framework/keep (docs/design/component-cache.md).
// A kept component is drawn as nobody, with only what its key says, in a
// render, an async context and a memory of its own: a fill. What it reads all
// the same is refused, and then nothing is kept: the visitor is drawn it in
// its place, as any component.
import { AsyncLocalStorage } from "node:async_hooks";
import { csrfRuntime, withI18n, withSite, withTheme } from "./internal";
import { LANGUAGE_HEADER } from "./i18n";
import { pageLanguage, pagePayload, serverTranslator, type I18nRuntime } from "./i18n-server";
import type { Kept, KeepSlot } from "./keep";
import { decodeProps, encodeProps, keepKey, KeepRefusal } from "./keep-key";
import { FILL_HEADER, READ_HEADER } from "./route-serve";
import { fillHere, ignoreStore, inFill, storeOf, type Watching } from "./keep-watch";
import { createTranslator } from "./messages";
import { OnlyIfDrawn } from "./only-if-drawn";
import { PAGE_HEADER, PRIVATE_RENDER_HEADER, permissionSlot, type PermissionAnswer, type PermissionScope } from "./permission-scope";
import type { ApiClient } from "./api";
import type { LoaderContext, Route } from "./router";
import { placeFact } from "./tenants";
import { SITE_HEADER, type Site } from "./sites";
import { TENANT_HEADER, tenantName } from "./tenants-server";
import { countryFrom, localsFrom, onceFor, pageAddress, requestApiClient, sessionFrom, SESSION_HEADER, LOCALS_HEADER, SHARED_RENDER_HEADER } from "./util";

/** On a shared render: a component of it was not kept, so the page is not either. */
export const UNKEPT_HEADER = "X-Borgo-Unkept";
// a component that was refused is not drawn twice for each of its visitors
const REFUSED_FOR = 5_000;
const REFUSED_MOST = 1_024;

type Element = import("react").ReactElement;
type Node = import("react").ReactNode;
type Around = { ctx: { context: object; parent: Around["ctx"] } | null; fmt: { mode: number; scope: number }; plain: boolean };
type Engine = {
  RawHtml: unknown;
  Unsupported: new () => Error & { reason: string };
  renderToHtml(element: unknown, options: object): string | Promise<{ shell: string; rest: AsyncIterable<string> }>;
  around(): Around | null;
  storage(): object | null | false;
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
  // the visitor's own client, for a component drawn in its place
  apiFor: (req: Request) => ApiClient;
  // the origin the app declares, if it does
  origin?: string | null;
  log?: (line: string) => void;
};

// one request, from the moment it is answered
type Asking = {
  req: Request;
  route: Route | null;
  client: ((type: unknown) => boolean) | null;
  shared: boolean;
  // a component of a shared render that was not kept, and why
  unkept: string | null;
  facts?: Facts;
};
type Facts = {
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

export type KeepServer = {
  around(answer: (req: Request) => Promise<Response>): (req: Request) => Promise<Response>;
  page(route: Route, client?: { has(type: object): boolean }): void;
  /** The scope of the fill that is asking, if one is. */
  permissions(): PermissionScope | undefined;
  /** What a shared render says of the components in it. */
  seal(headers: Headers): void;
};

const where = (kept: Kept) => `<${kept.name}>${kept.file ? ` (${kept.file})` : ""}`;

export function keepServer(slot: KeepSlot, wiring: KeepWiring): KeepServer {
  const { React, dev, render, languages } = wiring;
  const log = wiring.log ?? ((line: string) => console.error(line));
  const engineNow = () => wiring.renderer.engine?.() ?? null;
  const ready = async () => void (await wiring.renderer.state?.());
  const h = React.createElement as (type: unknown, props: unknown, ...children: unknown[]) => Element;
  const asking = new AsyncLocalStorage<Asking>();
  ignoreStore(asking);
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
    // the whole of what the fill is given of the visitor, hashed: no cookie sits in the store
    const visitor = new Bun.CryptoHasher("sha256")
      .update(JSON.stringify([req.headers.get("cookie"), req.headers.get(SESSION_HEADER), req.headers.get(LOCALS_HEADER)]))
      .digest("base64url");
    return (at.facts = {
      tenant: tenant ? [tenant.tenant.id, tenant.tenant.origin, tenant.stamp] : undefined,
      siteId: wiring.siteId?.(req),
      site: wiring.siteFor(req),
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
    // what the page did not provide, and would have been refused if it had
    contexts = new Set<object>();
    stores = new Set<AsyncLocalStorage<unknown>>();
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
    ) {
      this.ours = new Set([wiring.api, wiring.origin, facts.site?.origin, pageAddress(at.req, render).href].flatMap((one) => (one ? [new URL(one).origin] : [])));
      this.scope = this.permissions();
      this.given = this.context();
    }

    // recorded first: a catch, or a `?? "nobody"`, does not hide it
    refuse(door: string, message: string, fix: string): KeepRefusal {
      const refusal = new KeepRefusal(door, message, fix);
      this.refusal ??= refusal;
      return refusal;
    }

    store(store: AsyncLocalStorage<unknown>): void {
      if (store === engineNow()?.storage()) return;
      if (this.stores.has(store)) return;
      if (this.outside(() => storeOf(store)) !== undefined) {
        this.refuse("async context", "read an async context (AsyncLocalStorage) that holds a value of the request", "pass what it needs as a prop, or ignoreContext(storage) for one that says nothing of the visitor");
      } else this.stores.add(store);
    }

    // a React context read with no provider inside the component
    bare = (context: object): void => {
      const borgo = csrfRuntime();
      if (context === borgo?.island) throw new NotKept("it holds an <Island>");
      if (context === borgo?.context || context === borgo?.read) {
        throw this.refuse("csrf", "draws a form token (<CsrfField />), and a token is one visitor's", "draw the form outside of it");
      }
      if (this.contexts.has(context)) return;
      if (!provides(this.above, context)) return void this.contexts.add(context);
      if (context === borgo?.i18n) throw this.undeclared("the language", "language");
      if (context === borgo?.theme) throw this.undeclared("the theme", "theme");
      const name = (context as { displayName?: unknown }).displayName;
      throw this.refuse("context", `read ${typeof name === "string" && name ? `the React context ${name}` : "a React context"} the page provides around it`, "pass what it needs as a prop, or put the provider inside it");
    };

    undeclared(what: string, per: "visitor" | "language" | "theme"): KeepRefusal {
      return this.refuse(per, `read ${what}, and does not declare it`, per === "visitor" ? `per: ["visitor"] if it differs for each visitor, or a handler that does not ask who is there` : `per: ["${per}"]`);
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
      const theirs = this.kept.per.has("visitor") && cookie === this.at.req.headers.get("cookie");
      if (headers.has("authorization") || (cookie !== null && !theirs)) {
        throw this.refuse("credentials", `called ${url.pathname} of this app with a Cookie or an Authorization header written by hand`, "call it with the api it is given");
      }
      return (res) => this.judge(res, `${init?.method ?? "GET"} ${url.pathname}`, url.origin === new URL(wiring.api).origin);
    }

    // What an answer of the app's own api says of itself: Go marks what its
    // handler read, and an answer that is one visitor's says so
    judge(res: Response, call: string, watched: boolean): void {
      const visitor = this.kept.per.has("visitor");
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
      const { kept, facts, at } = this;
      const visitor = kept.per.has("visitor");
      const { req } = at;
      const headers: Record<string, string> = { ...wiring.apiDefaults, [FILL_HEADER]: [...kept.per].join(",") || "-", [PAGE_HEADER]: (visitor && req.headers.get(PAGE_HEADER)) || "-" };
      const tenant = req.headers.get(TENANT_HEADER);
      if (tenant) headers[TENANT_HEADER] = tenantName(tenant);
      if (facts.siteId) headers[SITE_HEADER] = facts.siteId;
      const spoken = req.headers.get(LANGUAGE_HEADER);
      if (kept.per.has("language") && spoken) headers[LANGUAGE_HEADER] = spoken;
      const given: Record<string, unknown> = {
        api: requestApiClient(wiring.api, headers, visitor ? req.headers.get("cookie") : null, undefined, wiring.retries, (method, res) => this.judge(res, `${method} ${new URL(res.url || wiring.api).pathname}`, true)),
        once: onceFor(),
        ...placeFact(facts.site),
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
      if (visitor) Object.assign(given, { session: sessionFrom(req, render), locals: localsFrom(req, render) });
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
      return withSite(node, facts.site);
    }
  }

  const named = (kept: Kept, draw: () => Node) => Object.defineProperty(draw, "name", { value: `keep(${kept.name})` });
  const provides = (list: Around["ctx"] | undefined, context: object) => {
    for (let one = list ?? null; one; one = one.parent) if (one.context === context) return true;
    return false;
  };

  // --- drawing it ------------------------------------------------------------

  // the component as any other of the page, with the visitor's own context
  const inPlace = (kept: Kept, props: object, at: Asking): Element => {
    const { req } = at;
    const facts = factsOf(at);
    const context = {
      api: wiring.apiFor(req),
      once: onceFor(),
      session: sessionFrom(req, render),
      locals: localsFrom(req, render),
      country: countryFrom(req, render),
      ...(facts.language ? { lang: facts.language } : {}),
      t: facts.language ? serverTranslator(languages!, facts.language) : createTranslator("en", {}),
      ...(facts.look ? { theme: facts.look.theme } : {}),
      ...placeFact(facts.site),
    };
    return h(named(kept, () => kept.draw(props, context)), null);
  };

  const refused = (kept: Kept, props: object, at: Asking, refusal: KeepRefusal, key?: string): Element => {
    const line = `${where(kept)}: ${refusal.message}`;
    if (dev) throw new Error(`${line}, so its output is not kept. Fix: ${refusal.fix} [BORGO_E4210]`);
    once(`${kept.name}\n${refusal.door}`, `borgo: ${line}, so its output is not kept and it is drawn for each request. Fix: ${refusal.fix} [BORGO_E4210]`);
    if (key !== undefined) {
      if (refusedUntil.size >= REFUSED_MOST) refusedUntil.delete(refusedUntil.keys().next().value!);
      refusedUntil.set(key, Date.now() + REFUSED_FOR);
    }
    at.unkept ??= `${kept.name} ${refusal.message}`;
    return inPlace(kept, props, at);
  };

  // (nobody looked at what it reads here, so a page kept for everybody is not kept with it)
  const notKept = (kept: Kept, props: object, at: Asking, why: string | null): Element => {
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

  // The output, as the pieces between the places of its ids; or why there is
  // none. What it throws is the component's own error
  const filled = async (engine: Engine, fill: Fill, props: object, around: Around): Promise<string[] | NotKept> => {
    // in every id the component makes, and in nothing else: nobody can know it
    const token = `k${crypto.randomUUID().replaceAll("-", "")}`;
    const client = fill.at.client;
    const options = {
      noClient: true,
      at: around.fmt,
      identifierPrefix: token,
      bare: fill.bare,
      onError: () => void (fill.failed = true),
      layers: {
        ...wiring.layers(),
        plain: true,
        bound: (type: unknown) => {
          if (type === OnlyIfDrawn) throw new NotKept("it holds an <OnlyIfDrawn>");
          if (type !== null && (typeof type === "function" || typeof type === "object") && client?.(type)) throw new NotKept("it holds a client component");
          return null;
        },
      },
    };
    let html = "";
    try {
      // from a microtask, where no walk of the renderer has its contexts open
      html = await Promise.resolve().then(() => inFill(fill, () => collected(engine, engine.renderToHtml(fill.element(props), options))));
    } catch (error) {
      if (fill.refusal) throw fill.refusal;
      if (error instanceof NotKept) return error;
      if (error instanceof engine.Unsupported) return new NotKept(`the renderer does not take ${error.reason} in it`);
      throw error;
    }
    if (fill.refusal) throw fill.refusal;
    if (fill.failed) return new NotKept("a part of it failed, and its fallback was drawn");
    return html.split(token);
  };

  // borgo dev draws with react-dom, and keeps nothing: the component is drawn
  // once as a fill for what it reads, and then in its place. Of the doors, a
  // React context is the one this does not see
  const tried = async (fill: Fill, props: object): Promise<void> => {
    try {
      await Promise.resolve().then(() =>
        inFill(fill, async () => new Response(await wiring.renderToReadableStream(fill.element(props), { onError: () => {} })).text()),
      );
    } catch {
      // its own error: it throws it again where it stands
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

  const start = async (kept: Kept, given: object, at: Asking, around: Around | null, outside: <R>(run: () => R) => R, id: string): Promise<Awaited<Node>> => {
    const { per } = kept;
    let key: string | undefined;
    try {
      const facts = factsOf(at);
      const text = encodeProps(given);
      const props = decodeProps(text);
      const answers = kept.options.can ? await asked(kept, props) : null;
      key = keepKey({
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
        props: text,
      });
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
      const fill = new Fill(kept, at, facts, answers, around?.ctx, outside);
      const engine = engineNow();
      if (!around || !engine) {
        await tried(fill, props);
        return inPlace(kept, given, at);
      }
      const html = await filled(engine, fill, props, around);
      if (html instanceof NotKept) return notKept(kept, given, at, html.message);
      return h(engine.RawHtml, { html: html.join(id) });
    } catch (error) {
      if (error instanceof KeepRefusal) return refused(kept, given, at, error, key);
      throw error;
    }
  };

  slot.host = {
    draw(kept, given) {
      // first: a hook tells whoever calls this outside a render that it is the
      // renderer's, and its value is where the component stands on this page
      const id = React.useId().replace(/[^A-Za-z0-9]/g, "");
      const outer = fillHere() as Fill | undefined;
      if (outer) {
        // inside another: part of that one's output, held to what that one declares
        try {
          const props = decodeProps(encodeProps(given));
          return h(named(kept, () => kept.draw(props, outer.given)), null);
        } catch (error) {
          throw error instanceof KeepRefusal ? outer.refuse(error.door, `holds <${kept.name}>: ${error.message}`, error.fix) : error;
        }
      }
      const at = storeOf(asking);
      if (!at) throw new Error(`${where(kept)} is drawn outside a request [BORGO_E4211]`);
      // borgo export: its api is no front's, and says nothing of what it read
      if (!render) return notKept(kept, given, at, null);
      const around = engineNow()?.around() ?? null;
      // react-dom draws this page: the renderer is loading, off, or handed it back
      if (!around && !dev) return notKept(kept, given, at, null);
      if (around && !around.plain) return notKept(kept, given, at, "it stands inside a client component, a <select> or the head");
      return start(kept, given, at, around, AsyncLocalStorage.snapshot() as <R>(run: () => R) => R, id);
    },
  };

  return {
    around: (answer) => (req) => {
      const shared = req.headers.get(SHARED_RENDER_HEADER) === "1";
      const at: Asking = { req, route: null, client: null, shared, unkept: null };
      // the copy everybody is served is not one of the first pages of a process, which react-dom draws
      return shared ? ready().then(() => asking.run(at, answer, req)) : asking.run(at, answer, req);
    },
    page(route, client) {
      const at = storeOf(asking);
      if (!at) return;
      at.route = route;
      at.client = client ? (type) => client.has(type as object) : null;
      // the language is the route's, and the page an error ends in is another
      at.facts = undefined;
    },
    permissions: () => (fillHere() as Fill | undefined)?.scope,
    seal(headers) {
      const unkept = storeOf(asking)?.unkept;
      // a header's value is of visible characters
      if (unkept) headers.set(UNKEPT_HEADER, unkept.replace(/[^\x20-\x7e]/g, "?").slice(0, 300));
    },
  };
}
