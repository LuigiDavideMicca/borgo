// What useApi() reads: a React context around a server page, with the client
// the page's loader has. It is of the tree, as usePermissions()'s is, and
// says whose page it is wherever the drawing goes on.
//
// useApi comes from the entry every app imports, so nothing says beforehand
// that an app has it, and React is not followed for it (react-contexts.ts).
// What following finds out is held here by the renderer instead: a page is
// drawn by one, which leaves its mark in React while it draws, and a
// component another one draws - an e-mail, a PDF, react-dom/server.edge -
// reads what the page's left in the context, whoever's. That one is refused.
import type { Context, ReactNode } from "react";
import type { ApiClient, ApiReader } from "./api";
import { lost } from "./request-store";

type ReactLike = typeof import("react");
export type PageApi = {
  client: () => ApiClient;
  // the page has been drawn, or its visitor has left
  over: () => boolean;
  // what a component has asked and is waiting for
  waiting?: Set<string>;
  reader?: ApiReader;
  // borgo export: before the first question, whether it may be asked, and the api it is asked of
  ready?: () => Promise<void> | undefined;
};
type Given = { page: PageApi; by: unknown };
type Slot = {
  react: ReactLike;
  given: Context<Given | null>;
  // whether what is drawn is drawn by the browser too, where react-dom draws the page
  browser: Context<boolean>;
  // the same where borgo's renderer does
  inClient: () => boolean;
  Around: (props: { page: PageApi; children?: ReactNode }) => ReactNode;
  read: () => ApiReader;
  exporting?: (path: string) => Promise<void>;
};

const SLOT = Symbol.for("borgo.api");
const slot = (): Slot | undefined => (globalThis as { [SLOT]?: Slot })[SLOT];
const CODE = "[BORGO_E4217]";
const FROM_LOADER = "ask in the page's loader and pass the answer as a prop";

/** From here on useApi() answers in this process (index.ts finds it by its symbol, and holds nothing of it). */
export function openApi(react: ReactLike, inClient: () => boolean): void {
  const internals = (react as unknown as Record<string, { H?: { useContext?: unknown } | null } | undefined>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const given = react.createContext<Given | null>(null);
  given.displayName = "useApi";
  const browser = react.createContext(false);
  // each renderer reads a context with a function of its own, whoever stands in front of its hooks (boundaries-react.ts)
  const drawer = () => internals?.H?.useContext;
  // a component, since only what is being drawn knows who draws
  const Around: Slot["Around"] = ({ page, children }) => react.createElement(given.Provider, { value: { page, by: drawer() } }, children);
  const read = (): ApiReader => {
    const why = lost();
    if (why) throw new Error(`useApi(): ${why}`);
    if (!internals?.H) throw new Error(`useApi() was called where no component is being drawn: call it at the top of the component, before the first await, and keep what it returns ${CODE}`);
    const at = react.useContext(given);
    if (!at) throw new Error(`useApi() was called outside of a server page (hydrate = false): a page that hydrates is drawn by the browser too, so ${FROM_LOADER}; a render of your own - an e-mail, a PDF - is given one the same way ${CODE}`);
    if (at.by !== drawer()) throw new Error(`useApi() was called in a render the app started itself, an e-mail or a fragment, and it cannot be told whose page that is: ask before it, and pass it the answer as a prop ${CODE}`);
    if (react.useContext(browser) || inClient()) throw new Error(`useApi() was called in a client component or an island, which the browser draws too: ask in the server component above it and pass the answer as a prop, or call api() from an event or an effect ${CODE}`);
    return readerOf(at.page);
  };
  (globalThis as { [SLOT]?: Slot })[SLOT] = { react, given, browser, inClient, Around, read };
}

// Two that are asked for together are awaited one after the other: the second
// may fail before it is, and is no unhandled rejection of the process's
const kept = <T>(asked: Promise<T>): Promise<T> => (asked.catch(() => {}), asked);

// one for a page, so that it is the same argument of cache() in each component
const readerOf = (page: PageApi): ApiReader =>
  (page.reader ??= ((route: string, ...options: unknown[]) => {
    const refused = (why: string) => kept(Promise.reject(new Error(`useApi(): ${why} ${CODE}`)));
    if (page.over()) return refused(`${JSON.stringify(route)} was asked when the page it was given for was over, or its visitor had left: it answers as that visitor, so it is not to be kept in a module or used by another request. Call useApi() in each component that asks`);
    // (by the first letters and not by the word: a tab or a byte order mark before POST is no part of one)
    if (route.includes(" ") && !/^(GET|HEAD) /.test(route)) return refused(`${JSON.stringify(route)} is no GET, and a page may be drawn more than once: a component only reads. Do it in an action, in the loader, or in the browser`);
    const waiting = (page.waiting ??= new Set());
    waiting.add(route);
    const ask = () => (page.client() as unknown as (route: string, ...options: unknown[]) => Promise<unknown>)(route, ...options);
    const ready = page.ready?.();
    return kept((ready ? ready.then(ask) : ask()).finally(() => waiting.delete(route)));
  }) as unknown as ApiReader);

/** A page, or a part of one that has a client of its own (keep-server.ts), with what useApi() answers in it. */
export function withApi(element: ReactNode, page: PageApi): ReactNode {
  const open = slot();
  return open ? open.react.createElement(open.Around, { page }, element) : element;
}

/** A page borgo export leaves out, which says so itself in one line: no fault of the app, for no log and no reporter. */
export class LeftOut extends Error {
  constructor(message: string, readonly page: string) {
    super(message);
  }
}

/** Of the page being drawn: one kept in a module, and met by a page that is written, is why that one failed. */
export const isLeftOut = (error: unknown, req: Request) => error instanceof LeftOut && error.page === new URL(req.url).pathname;

/** borgo export is told of each question, by the path of its page, before it is asked (export.ts). */
export function askedInExport(told: (path: string) => Promise<void>): void {
  slot()!.exporting = told;
}

/** What stands in a client component is drawn by the browser too, and a server child of one is not. */
export function clientSide<T>(react: unknown, element: T, inside: boolean): T {
  const open = slot();
  return open && open.react.createElement === (react as ReactLike).createElement ? (open.react.createElement(open.browser.Provider, { value: inside }, element as ReactNode) as T) : element;
}

/** The contexts themselves, for who must know that they are borgo's. */
export const apiContexts = (): unknown[] => {
  const open = slot();
  return open ? [open.given, open.browser] : [];
};

type ApiFor = (req: Request, onSetCookie?: (cookies: string[]) => void, told?: (call: string, res: Response) => void) => ApiClient;
type Page = PageApi & { left: boolean; done: boolean };

/**
 * The client of each page: the one its loader was handed, found by the
 * function that is told of its cookies, or one made as that is where the page
 * has no loader. `again`: a page is drawn as often as somebody likes, and is
 * never over (drawing-process.ts).
 */
export function pageApis(make: ApiFor, again: boolean, say: (line: string) => void) {
  const pages = new WeakMap<Request, Page>();
  const clients = new WeakMap<object, ApiClient>();
  const open = (req: Request, onSetCookie?: (cookies: string[]) => void): Page => {
    const page: Page = {
      left: false,
      done: false,
      ready: () => slot()?.exporting?.(new URL(req.url).pathname),
      over: () => !again && (page.done || req.signal.aborted),
      client: () => {
        const made = (onSetCookie && clients.get(onSetCookie)) ?? make(req, onSetCookie);
        page.client = () => made;
        return made;
      },
    };
    pages.set(req, page);
    return page;
  };
  const of = (req: Request) => pages.get(req) ?? open(req);
  return {
    apiFor: ((req, onSetCookie, told) => {
      const client = make(req, onSetCookie, told);
      if (onSetCookie) clients.set(onSetCookie, client);
      return client;
    }) as ApiFor,
    /** A page of the request is about to be loaded: what its loaders are told of cookies with. */
    loads(req: Request, onSetCookie?: (cookies: string[]) => void): (cookies: string[]) => void {
      const told = (cookies: string[]) => {
        if (page.left && page.waiting?.size) {
          const names = cookies.map((one) => one.split("=")[0]!.trim()).join(", ");
          say(`borgo: ${new URL(req.url).pathname}: ${[...page.waiting].join(" or ")}, asked by a component under <Suspense>, answered with a cookie (${names}) when the headers of the page had left, so the browser does not get it: ask that route in the loader or the guard [BORGO_E4218]`);
        }
        onSetCookie?.(cookies);
      };
      const page = open(req, told);
      return told;
    },
    around: (element: ReactNode, req: Request): ReactNode => withApi(element, of(req)),
    of,
    /** The headers have left. */
    left: (req: Request) => void (pages.has(req) && (pages.get(req)!.left = true)),
    /** The page is drawn to its end, or nobody is there to be sent the rest. */
    over: (req: Request) => void (of(req).done = true),
  };
}
