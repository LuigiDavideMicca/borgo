// The server's half of live() (keep.ts): a component that is drawn for each
// visitor on a page that is kept for everybody. Two draws. The shared render of
// the page puts its fallback where it stands and says where that is (the
// frame); the front keeps the page in pieces around it (isr_live.go), and asks
// for the parts of each visitor behind the internal key (docs/design/component-cache.md).
import type { Context, ReactElement, ReactNode } from "react";
import { csrfRuntime } from "./internal";
import type { KeptIslands } from "./island-server";
import type { Live } from "./keep";
import { decodeProps, encodeProps, KeepRefusal } from "./keep-key";
import { OnlyIfDrawn } from "./only-if-drawn";
import { permissionsContext } from "./permission-context";
import { isUndecided } from "./undecided";

export type Ctx = { context: object; parent: Ctx } | null;
type Fmt = { mode: number; scope: number };
/** One live component where the shared render met it, as the front hands it back. */
export type LivePart = { name: string; props: string; mode: number; scope: number; above: string[] };
/** What the end of a kept page holds already, for who writes it again with the parts' own (util.ts). */
export type PageEnd = { bound: boolean; reacts: boolean; adapters: unknown; islands: KeptIslands | null };
/** What the front asks: the parts of a kept page, for the visitor of this request. */
export type LiveAsk = { nonce: string; parts: LivePart[]; page: PageEnd };
/** A part as it was drawn; `bar`: it can be drawn with its page alone, which is not to be kept then. */
export type DrawnPart = { html: string } | { failed: true } | { bar: string };

// of one request that draws the shared copy
export type LivePlaces = { token: string; parts: LivePart[]; end: PageEnd | null };

type Engine = {
  Unsupported: new () => Error & { reason: string };
  renderToHtml(element: unknown, options: object): string | Promise<{ shell: string; rest: AsyncIterable<string> }>;
};

const where = (one: Live) => `<${one.name}>${one.file ? ` (${one.file})` : ""}`;

export class LiveRefusal extends Error {}

const BAR_MS = 60_000;

/** The front's question, when it is whole. */
export function readLiveAsk(text: string): (LiveAsk & { build: string }) | null {
  try {
    const ask = JSON.parse(text) as LiveAsk & { build: string };
    const parts = Array.isArray(ask?.parts) && ask.parts.every((one) => one && typeof one.name === "string" && typeof one.props === "string" && Number.isInteger(one.mode) && Number.isInteger(one.scope) && Array.isArray(one.above));
    return parts && typeof ask.build === "string" && typeof ask.nonce === "string" && ask.page && typeof ask.page === "object" ? ask : null;
  } catch {
    return null;
  }
}

// the contexts borgo itself provides on every page: a part is given its own of each
export function borgosContexts(): Set<unknown> {
  const { react: _, ...contexts } = csrfRuntime() ?? { react: null };
  return new Set<unknown>([...Object.values(contexts), permissionsContext()]);
}
const contextName = (context: object): string => String((context as Partial<Context<unknown>>).displayName ?? "");

/** The names of the contexts of the app and of its packages that a page provides where a component stands. */
export function namesAbove(ctx: Ctx): string[] {
  const ours = borgosContexts();
  const names = new Set<string>();
  for (let one = ctx; one; one = one.parent) if (!ours.has(one.context)) names.add(contextName(one.context));
  return [...names];
}

/**
 * Draws the component with what its visitor has. What it cannot do it cannot
 * do anywhere, so that it does not work on the page of today and fail on the
 * kept one: the answer has begun when it is drawn.
 */
export function drawLive(one: Live, props: object, context: object, refused: (error: LiveRefusal) => LiveRefusal): ReactNode | Promise<ReactNode> {
  const checked = <T>(out: T): T => {
    if (!(out instanceof Response)) return out;
    void out.body?.cancel().catch(() => {});
    throw refused(new LiveRefusal(`${where(one)} answered with a Response${out.headers.has("location") ? ", a redirect" : ""}: a live component is drawn when the answer has begun. Do it in the page's guard, which runs before the first byte [BORGO_E4214]`));
  };
  const thrown = (error: unknown): never => {
    checked(error);
    throw error;
  };
  try {
    const out = one.draw(props, context);
    return out instanceof Promise ? (out.then(checked, thrown) as Promise<ReactNode>) : checked(out);
  } catch (error) {
    return thrown(error);
  }
}

/** A cookie an api sends while a live component is drawn reaches nobody: the headers have left. */
export const cookieLost = (one: Live, call: string) =>
  new LiveRefusal(`${where(one)} called ${call}, which answered with a cookie: a live component is drawn when the headers have left, and the cookie would be lost. Call it from the page's guard, or from the browser [BORGO_E4214]`);

export function liveParts(deps: {
  lives: ReadonlyMap<string, Live>;
  engine: () => Engine | null;
  layers: () => object | undefined;
  once: (key: string, line: string) => void;
  report: (error: unknown, req: Request) => void;
}) {
  // what a render found out can only be drawn with its page: no page is kept with it for a while.
  // Not for good: it may have been one visitor's branch, and the others' page is as good as it was
  const barred = new Map<string, { why: string; until: number }>();
  return {
    barred(name: string): string | undefined {
      const said = barred.get(name);
      if (said && said.until <= Date.now()) barred.delete(name);
      else return said?.why;
    },

    // The page as the front keeps it: where each part stands in its bytes. The
    // marks hold a word nobody could know when the page's own texts were
    // written, and each is there once and in order, or there is no frame
    frame(text: string, { token, parts, end }: LivePlaces, build: string, guarded: boolean): { head: string; html: string } | string {
      const pieces = text.split(new RegExp(`<!--${token}([sez])(\\d*)-->`));
      const encoder = new TextEncoder();
      const placed: { at: number; to: number; ask: LivePart }[] = [];
      let html = pieces[0]!;
      let at = encoder.encode(html).length;
      let open = -1;
      let tail = -1;
      for (let i = 1; i < pieces.length; i += 3) {
        const [kind, number, bytes] = [pieces[i], Number(pieces[i + 1]), pieces[i + 2]!];
        if (kind === "s" && open < 0 && tail < 0 && parts[number] && !placed.some((one) => one.ask === parts[number])) {
          open = number;
          placed.push({ at, to: -1, ask: parts[number]! });
        } else if (kind === "e" && open === number) {
          placed.at(-1)!.to = at;
          open = -1;
        } else if (kind === "z" && open < 0 && tail < 0) tail = at;
        else return "a live component of it was drawn twice, or is not whole";
        html += bytes;
        at += encoder.encode(bytes).length;
      }
      if (open >= 0 || tail < 0 || !end || !placed.length) return "its live components are not in what was drawn";
      return { head: JSON.stringify({ build, guarded, parts: placed, tail, page: end }), html };
    },

    async draw(part: LivePart, n: number, at: { owner: object; req: Request; client: ((type: unknown) => boolean) | null }, context: (one: Live, refused: (error: LiveRefusal) => LiveRefusal) => object, around: (element: ReactElement) => ReactNode, nonce: string, h: (type: unknown, props: unknown) => ReactElement): Promise<DrawnPart> {
      const one = deps.lives.get(part.name);
      const engine = deps.engine();
      let bar: string | null = null;
      let refusal: LiveRefusal | null = null;
      const barring = (why: string): Error => {
        bar ??= why;
        return new Error(why);
      };
      try {
        if (!one || !engine) throw new Error(`the live component ${part.name} is not in this build`);
        const refused = (error: LiveRefusal) => (refusal ??= error);
        const given = context(one, refused);
        const props = decodeProps(part.props);
        const ours = borgosContexts();
        const element = around(h(Object.defineProperty(() => drawLive(one, props, given, refused), "name", { value: `live(${one.name})` }), null));
        const out = await engine.renderToHtml(element, {
          noClient: true,
          // it is sent when all of it is there
          complete: true,
          owner: at.owner,
          at: { mode: part.mode, scope: part.scope, sel: null, un: null },
          identifierPrefix: `live${n}`,
          nonce: nonce || undefined,
          onError: (error: unknown) => deps.report(error, at.req),
          bare: (context: object) => {
            const name = contextName(context);
            if (!ours.has(context) && part.above.includes(name)) throw barring(`reads ${name ? `the React context ${name}` : "a React context with no displayName"}, which the page may provide above it: the part is drawn without its page. Pass what it needs as a prop, or put the provider inside it`);
          },
          layers: {
            ...deps.layers(),
            plain: true,
            hole: (type: unknown) => {
              if (type === OnlyIfDrawn) throw barring("holds an <OnlyIfDrawn>");
              if (type !== null && (typeof type === "function" || typeof type === "object") && at.client?.(type)) {
                const { displayName, name } = type as { displayName?: unknown; name?: unknown };
                throw barring(`holds the client component ${[displayName, name].find((said) => typeof said === "string" && said) ?? "of a file"}: use an <Island>`);
              }
              return null;
            },
          },
        });
        let html = typeof out === "string" ? out : out.shell;
        if (typeof out !== "string") for await (const more of out.rest) html += more;
        if (!bar && !refusal) return { html };
        throw refusal ?? new Error(bar!);
      } catch (error) {
        if (!bar && engine && error instanceof engine.Unsupported) bar = `holds ${error.reason}, which the renderer does not take`;
        if (bar) {
          barred.set(part.name, { why: bar, until: Date.now() + BAR_MS });
          deps.once(`live\n${part.name}`, `borgo: ${one ? where(one) : part.name} ${bar}. The page it stands on is drawn whole for each request for the next ${BAR_MS / 1000} seconds, and is not kept meanwhile [BORGO_E4215]`);
          return { bar };
        }
        // (that one is in the log already, with its reason)
        if (!isUndecided(error) && !at.req.signal.aborted) {
          const why = (refusal ?? error) as { message?: unknown };
          console.error(`borgo: ${one ? where(one) : part.name} failed on a kept page, and its fallback is shown: ${why?.message ?? why}`);
          deps.report(refusal ?? error, at.req);
        }
        return { failed: true };
      }
    },
  };
}

/** The props as the frame has them, or why they cannot be in one. */
export function liveProps(props: object): string | KeepRefusal {
  try {
    return encodeProps(props);
  } catch (error) {
    if (error instanceof KeepRefusal) return error;
    throw error;
  }
}
