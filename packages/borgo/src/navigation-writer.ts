// The writer of a navigation by data (docs/design/navigation-format.md): a server page and its layouts, rendered by
// borgo's renderer (ssr-string/engine.js, `wire`) into the lines of an answer. A function, and no door: what asks for a
// page, who may have it and what is kept is navigation-server.ts. Behind BORGO_NAVIGATION.
import { boundaryToken, navigationLayers, referenceTable, type BoundaryRef, type DescriberReact } from "./boundaries";
import { unsaid } from "./island-server";
import { templateId, type Template } from "./navigation-build";
import { OnlyIfDrawn } from "./only-if-drawn";
import type { ReactNode } from "react";

// ---- the templates of the modules this process loaded
// The transform (`nav`) says of each piece of JSX it compiled what a drawn element carries - its HTML, or its
// operations - and the template it is: the same rule as `borgo build`, so an id is the build's
export type FoundTemplate = { id: string; template: string; open: string };
const byText = new Map<string, FoundTemplate>();
const byOps = new WeakMap<object, FoundTemplate>();
export function registerTemplates(templates: ReadonlyMap<string, Template>): void {
  for (const [as, template] of templates) {
    if (byText.has(as)) continue;
    const id = templateId(template);
    byText.set(as, { id, template: JSON.stringify(template), open: `["t","${id}"` });
  }
}
function find(as: string | object): FoundTemplate | undefined {
  if (typeof as === "string") return byText.get(as);
  let found = byOps.get(as);
  if (!found && (found = byText.get(JSON.stringify(as)))) byOps.set(as, found);
  return found;
}

// ---- where a layout, a slot of a layout or the page begins (2.2, "g"). It draws what it holds. `fallback`: given for the
// page and for nothing else - its ErrorBoundary export, null where it has none
export const Segment = ({ children }: { name: string; address: string; fallback?: unknown; children?: ReactNode }): ReactNode => children;

// ---- the client components of a page: the values of its table (boundaries.gen.ts), and the file that holds them
export type PageComponents = { table: WeakMap<object, BoundaryRef>; numbers: ReadonlyMap<string, number>; code: [number, string, string][] };
export function pageComponents(values: readonly unknown[], file: string): PageComponents {
  const refs: BoundaryRef[] = [];
  const table = referenceTable(values, refs);
  // (a component is called by its place in the table, and never by the name it has in the source)
  const numbers = new Map(refs.map((ref, n) => [String(ref), n]));
  return { table, numbers, code: refs.map((ref, n) => [n, file, Array.isArray(ref) ? ref.join(".") : String(ref)]) };
}
const NONE: PageComponents = { table: new WeakMap(), numbers: new Map(), code: [] };

type Engine = { renderToHtml: (element: unknown, options: object) => string | Promise<{ shell: string; rest: AsyncIterableIterator<string> }>; wireWord: (error: unknown) => string; Unsupported: new (...a: never[]) => Error & { reason: string } };
export type NavigationPage = {
  build: string;
  // the page's file, as the build names it
  route: string;
  // the file of the route's templates, and the ids in it (navigation-build.ts)
  tpl: string;
  file: ReadonlySet<string>;
  components?: PageComponents;
  // the rest of the header (2.1), as the caller's filters left it
  header?: Record<string, unknown>;
};
export type NavigationOptions = {
  onError?: (error: unknown) => unknown;
  // the contexts of borgo's own that a page is wrapped in: a server component may read them anywhere, for no component
  // of an app provides one
  own?: ReadonlySet<unknown>;
  // whose render it is (keep-server.ts)
  owner?: unknown;
  // the islands of other frameworks: of a line that is written, what goes before it (adapter-server.ts, AnswerIslands)
  rows?: (line: string) => string[];
};
export type Answer = {
  // the lines, in pieces of whole lines. Leaving the loop, or `return()`, gives the render up
  lines: AsyncIterableIterator<string>;
  // what the caller must know and the lines do not say. Whole when the lines are at their end. `thrown`: the page itself
  // threw before its first line, and there is no page
  facts: { csrf: boolean; thrown?: { error: unknown } };
};

const line = (value: unknown) => JSON.stringify(value) + "\n";
// (nobody is drawn the page: the name of its file is not told, 2.5)
const says = (page: Pick<NavigationPage, "build" | "route">, token: string, kind: "load" | "go", what: string) => line(["borgo", 1, token, page.build, page.route, {}]) + line([kind, token, what]);
// (section 6)
export type LoadReason = "build" | "element" | "raw" | "limit" | "hydrate" | "entry" | "error";
export const loadAnswer = (page: Pick<NavigationPage, "build" | "route">, reason: LoadReason): string => says(page, boundaryToken(), "load", reason);
// Sent elsewhere: an address of this site or an http one, and otherwise the document's own answer decides
export const goAnswer = (page: Pick<NavigationPage, "build" | "route">, url: string): string => (/^(?:https?:\/\/|\/(?![\/\\]))/i.test(url) && !/[\u0000-\u0020\\]/.test(url) ? says(page, boundaryToken(), "go", url.toWellFormed()) : loadAnswer(page, "error"));

// The pages whose client components are rendered for an answer (engine.js, wireComponent), by their table: found out
// by the first answer that needs it, and known from then on
const rendered = new WeakSet<object>();

export function navigationAnswer(engine: Engine, React: DescriberReact, element: unknown, page: NavigationPage, options: NavigationOptions = {}): Answer {
  const components = page.components ?? NONE;
  const facts: Answer["facts"] = { csrf: false };
  const token = boundaryToken();
  const { code } = components;
  const header = { tpl: page.tpl, ...(code.length ? { code } : {}), ...page.header };
  let wire: { cancel?: () => void } = {};
  const draw = () =>
    engine.renderToHtml(element, {
      fragment: true,
      identifierPrefix: token,
      onError: options.onError,
      owner: options.owner,
      wire: wire = {
        token, build: page.build, route: page.route, header, find, file: page.file, facts,
        bound: navigationLayers(components.table, React, components.numbers),
        guard: (type: unknown) => type === OnlyIfDrawn,
        segment: Segment,
        own: options.own ?? NOTHING,
        rows: options.rows,
        rendered: rendered.has(components.table),
        needed: () => void rendered.add(components.table),
      } as { cancel?: () => void },
    });
  let done = false;
  let rest: AsyncIterableIterator<string> | undefined;
  const first = async (): Promise<string> => {
    for (let again = false; ; again = true) {
      try {
        const made = draw();
        if (typeof made === "string") {
          done = true;
          return made;
        }
        const { shell, rest: more } = await made;
        if (done) void more.return!();
        else rest = more;
        return shell;
      } catch (error) {
        if (done) return "";
        if (!again && error instanceof engine.Unsupported && error.reason === "rendered") continue;
        done = true;
        // (an error of the page's is the caller's to hear of: the renderer tells of those a Suspense holds)
        if (!(error instanceof engine.Unsupported)) {
          facts.thrown = { error };
          options.onError?.(error);
        }
        return says(page, token, "load", engine.wireWord(error));
      }
    }
  };
  let started = false;
  const lines: AsyncIterableIterator<string> = {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      if (!started) {
        started = true;
        if (done) return { value: undefined, done: true };
        const value = await first();
        return value === "" ? { value: undefined, done: true } : { value, done: false };
      }
      if (done || !rest) return { value: undefined, done: true };
      const got = await rest.next();
      if (got.done) done = true;
      return got;
    },
    async return() {
      done = true;
      if (rest) await rest.return!();
      else wire.cancel?.();
      return { value: undefined, done: true };
    },
  };
  return { lines, facts };
}
const NOTHING: ReadonlySet<unknown> = new Set();

// One part of an answer that is kept (keep-server.ts, live), for the visitor who asks: the lines that bring it, under the
// token of the answer it comes after. That one is of everybody who asks, and the ids of what a part holds begin with it: a
// text of a visitor's could say the id of an island of the copy, or of one a part threw away, and be given what is told of
// it. So a part is drawn under a token nobody knows; where it is there it says the answer's nowhere (`-` in its place:
// nothing could be put together from what is left), and then its own is made the answer's. `sent`: the templates that answer has brought, and those of the parts before this one
export type AnswerPart = { token: string; number: number; file: ReadonlySet<string>; sent: Set<string> };
export async function navigationPart(engine: Engine, React: DescriberReact, element: unknown, { token, number, file, sent }: AnswerPart, options: NavigationOptions & { at: object; bare: (context: object) => void; client: (type: unknown) => void }): Promise<string> {
  const none = navigationLayers(NONE.table, React, NONE.numbers);
  const own = boundaryToken();
  const made = await engine.renderToHtml(element, {
    identifierPrefix: `${own}l${number}`,
    at: options.at,
    onError: options.onError,
    owner: options.owner,
    bare: options.bare,
    wire: {
      token: own, build: "", route: "", header: {}, find, file, facts: {},
      bound: { ...none, bound: (type: unknown, ...more: [unknown, never]) => (options.client(type), none.bound(type, ...more)) },
      guard: () => false,
      segment: Segment,
      own: options.own ?? NOTHING,
      rows: options.rows,
      complete: true,
      needed: () => {},
    },
  });
  const lines = (typeof made === "string" ? made : made.shell).split("\n").slice(1, -2);
  const begins = `["n","${own}",`;
  if (!lines.at(-1)?.startsWith(begins)) throw new Error("its answer is not whole");
  lines.push(`["w","${own}",${number},${lines.pop()!.slice(begins.length)}`);
  const said = lines
    .filter((one) => {
      const id = one.startsWith('["d",') ? (JSON.parse(one) as string[])[2]! : null;
      return id === null || (!sent.has(id) && sent.add(id));
    })
    .map((one) => `${one}\n`)
    .join("");
  return unsaid(token)(said).replaceAll(own, token);
}
