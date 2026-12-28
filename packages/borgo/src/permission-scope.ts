// The server's half of borgo-framework/permissions: which request a question
// belongs to, what Go answered it, and what the answer does to caches. The
// design is docs/design/permissions.md.

import { makeApiClient, type ApiClient } from "./api";

export type PermissionAnswer = { allowed: boolean[]; session: boolean };

export type PermissionScope = {
  // an answer for each resource; [undefined] for an action on nothing
  ask(action: string, resources: unknown[]): Promise<PermissionAnswer>;
  // an api call of this request may have changed who asks: it was no GET, or
  // it answered with cookies
  changed(setCookies?: string[]): void;
  // a //borgo:export function answered (go-call.ts): it may have as well, in
  // a request that changes things
  exported(): void;
  // an answer this request was given had asked in Go
  heard(): void;
  // the answer has a part that may still ask once its headers are gone
  late(): void;
  // the finished answer, private when it has to be
  seal(res: Response): void;
};

type Slot = {
  // borgo-framework/permissions was imported by something of the app's
  used: boolean;
  current: (() => PermissionScope | undefined) | null;
};

// the front's name for the page's request, handed back with its questions and
// its api calls: go knows whose it is. On a render that is about nobody, "-"
export const PAGE_HEADER = "X-Borgo-Page";

const SLOT = Symbol.for("borgo.permissions");

// one per process, however many copies of this module a process holds
export const permissionSlot = (): Slot => ((globalThis as { [SLOT]?: Slot })[SLOT] ??= { used: false, current: null });

// a page that asked: the go front takes what a CDN reads out of the answer,
// its page cache refuses the copy, and borgo export the page
export const PRIVATE_RENDER_HEADER = "X-Borgo-Private";

export type PermissionScopeOptions = {
  req: Request;
  // go's internal listener, what a call to it carries, and how often a
  // refused connection is tried again
  api: string;
  headers: Record<string, string>;
  retries: number;
  // a render somebody keeps - the page cache's copy, an export: it is about
  // nobody, so nothing is asked and every answer is no
  kept: boolean;
  freshCookies: (cookie: string | null, set: string[]) => string;
  warn: (line: string) => void;
  // borgo dev's overlay: a question that could not be decided is a mistake
  failed?: (error: Error) => void;
};

// an id is a string, or a number that is itself when it is written: one over
// 2^53 has lost digits before it came here, and would be about another thing
const idOf = (resource: unknown): string | null =>
  resource === undefined ? "" : typeof resource === "string" ? resource : typeof resource === "number" && Number.isSafeInteger(resource) ? String(resource) : null;
const kindOf = (value: unknown) => (Array.isArray(value) ? "an array" : typeof value === "number" ? `the number ${value}` : value === null ? "null" : `a ${typeof value}`);

export function permissionScope(options: PermissionScopeOptions): PermissionScope {
  const { req, kept } = options;
  let asked = false;
  let late = false;
  let changes = 0;
  const set: string[] = [];
  // a request that may change something remembers nothing: what it changed may
  // be what the next question is about
  const remembers = req.method === "GET" || req.method === "HEAD";
  const answers = new Map<string, Promise<PermissionAnswer>>();
  const no = (resources: unknown[]): PermissionAnswer => ({ allowed: resources.map(() => false), session: false });

  const undecided = (action: string, why: string) => {
    const line = `permission ${JSON.stringify(action)} was denied, not decided: ${JSON.stringify(why).slice(1, -1)}`;
    options.warn(line);
    options.failed?.(new Error(line));
  };

  const question = async (action: string, resources: string[]): Promise<PermissionAnswer> => {
    const cookies = set.length ? options.freshCookies(req.headers.get("cookie"), set) : undefined;
    // no longer than the visitor waits: go ends the decision with the page
    const send = (url: URL, init: RequestInit) => fetch(url, { ...init, signal: req.signal });
    const api = makeApiClient(options.api, options.headers, undefined, options.retries, send) as unknown as ApiClient & ((route: string, opts: { body: unknown }) => Promise<unknown>);
    try {
      const said = (await api("POST /__borgo/permit", {
        body: { action, resources, changes, ...(cookies === undefined ? {} : { cookies }) },
      })) as { allowed?: unknown; session?: unknown; why?: unknown } | undefined;
      // borgo dev alone says why; in production the line is in go's log
      if (typeof said?.why === "string") options.failed?.(new Error(`permission ${JSON.stringify(action)} was denied, not decided: ${said.why}`));
      const allowed = said?.allowed;
      if (!Array.isArray(allowed) || allowed.length !== resources.length) throw new Error("go's answer is not one for each resource");
      // a yes is the word true and nothing else
      return { allowed: allowed.map((one) => one === true), session: said?.session === true };
    } catch (error) {
      // nobody is there to be told
      if (!req.signal.aborted) undecided(action, `${error instanceof Error ? error.message : String(error)} (is there a //borgo:permit in api/?)`);
      return no(resources);
    }
  };

  return {
    async ask(action, resources) {
      // before anything that can fail: a page is private for having asked,
      // whatever it was told
      asked = true;
      if (kept) return no(resources);
      const ids = resources.map(idOf);
      const wrong = ids.indexOf(null);
      if (typeof action !== "string" || wrong !== -1) {
        undecided(String(action), typeof action !== "string" ? `the action is ${kindOf(action)}` : `the resource is ${kindOf(resources[wrong])}, and an id is a string or a whole number`);
        // go still says who asks: a denial is a 401 or a 403
        return { ...no(resources), session: (await question("", [""])).session };
      }
      if (!ids.length) return { allowed: [], session: false };
      if (!remembers || changes > 0) return question(action, ids as string[]);
      const key = JSON.stringify([action, ids]);
      let answer = answers.get(key);
      if (!answer) answers.set(key, (answer = question(action, ids as string[])));
      return answer;
    },
    changed(setCookies = []) {
      set.push(...setCookies);
      changes++;
    },
    exported() {
      if (!remembers) changes++;
    },
    heard() {
      asked = true;
    },
    late() {
      late = true;
    },
    seal(res) {
      // what streams has sent its headers before its last part ran, and that
      // one may ask: private from the start. A copy that is kept was drained,
      // and says for itself. Go refuses the question that is missed here
      const streams = late && !kept && !res.headers.has("content-length") && res.status !== 204 && (res.status < 300 || res.status >= 400);
      if (asked || streams) sealPrivate(res);
    },
  };
}

export function sealPrivate(res: Response): void {
  res.headers.set("Cache-Control", "private, no-store");
  res.headers.set(PRIVATE_RENDER_HEADER, "1");
}
