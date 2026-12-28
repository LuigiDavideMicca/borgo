// The server's half of borgo-framework/permissions: which request a question
// belongs to, what Go answered it, and what the answer does to caches. The
// design is docs/design/permissions.md.

import { makeApiClient, type ApiClient } from "./api";

export type PermissionAnswer = { allowed: boolean; session: boolean };

export type PermissionScope = {
  ask(action: string, resource: unknown): Promise<PermissionAnswer>;
  // an api call of this request answered with cookies
  wrote(setCookies: string[]): void;
  // the finished answer, private when it has to be
  seal(res: Response): void;
};

type Slot = {
  // borgo-framework/permissions was imported by something of the app's
  used: boolean;
  current: (() => PermissionScope | undefined) | null;
};

const SLOT = Symbol.for("borgo.permissions");

// one per process, however many copies of this module a process holds
export const permissionSlot = (): Slot => ((globalThis as { [SLOT]?: Slot })[SLOT] ??= { used: false, current: null });

// a page that asked: the go front takes what a CDN reads out of the answer,
// its page cache refuses the copy, and borgo export the page
export const PRIVATE_RENDER_HEADER = "X-Borgo-Private";

const SESSION_COOKIE = "borgo_session";
const isSessionCookie = (cookie: string) => cookie.slice(0, cookie.indexOf("=")).trim() === SESSION_COOKIE;

export type PermissionScopeOptions = {
  req: Request;
  // go's internal listener, what a call to it carries, and how often a
  // refused connection is tried again
  api: string;
  headers: Record<string, string>;
  retries: number;
  // the X-Borgo-Session the front stated, or null: handed back as it came
  stated: string | null;
  // a render somebody keeps - the page cache's copy, an export: it is about
  // nobody, so nothing is asked and every answer is no
  kept: boolean;
  freshCookies: (cookie: string | null, set: string[]) => string;
  warn: (line: string) => void;
};

const NO: PermissionAnswer = { allowed: false, session: false };

export function permissionScope(options: PermissionScopeOptions): PermissionScope {
  const { req, kept } = options;
  let asked = false;
  const set: string[] = [];
  let sessionWritten = false;
  // a request that may change something remembers nothing: what it changed may
  // be what the next question is about
  const remembers = req.method === "GET" || req.method === "HEAD";
  const answers = new Map<string, Promise<PermissionAnswer>>();

  const question = async (action: string, resource: string): Promise<PermissionAnswer> => {
    const cookie = req.headers.get("cookie");
    const headers = { ...options.headers };
    if (options.stated) headers["X-Borgo-Session"] = options.stated;
    if (sessionWritten) {
      const fresh = options.freshCookies(cookie, set);
      if (fresh) headers.cookie = fresh;
    }
    const api = makeApiClient(options.api, headers, undefined, options.retries) as unknown as ApiClient & ((route: string, opts: { body: unknown }) => Promise<unknown>);
    try {
      const said = (await api("POST /__borgo/permit", {
        body: { action, resource, ...(sessionWritten ? { before: cookie ?? "" } : {}) },
      })) as Partial<PermissionAnswer> | undefined;
      // a yes is the word true and nothing else
      return { allowed: said?.allowed === true, session: said?.session === true };
    } catch (error) {
      options.warn(`permission ${action} was denied, not decided: ${error instanceof Error ? error.message : String(error)} (is there a //borgo:permit in api/?)`);
      return { allowed: false, session: options.stated !== null };
    }
  };

  return {
    async ask(action, resource) {
      // before anything that can fail: a page is private for having asked,
      // whatever it was told
      asked = true;
      if (kept) return NO;
      if (typeof action !== "string" || (resource !== undefined && typeof resource !== "string" && typeof resource !== "number")) {
        options.warn(`permission ${String(action)} was denied, not decided: the resource is ${Array.isArray(resource) ? "an array" : `a ${typeof resource}`}, and an id is a string or a number`);
        return { allowed: false, session: options.stated !== null };
      }
      const of = resource === undefined ? "" : String(resource);
      if (!remembers || sessionWritten) return question(action, of);
      const key = JSON.stringify([action, of]);
      let answer = answers.get(key);
      if (!answer) answers.set(key, (answer = question(action, of)));
      return answer;
    },
    wrote(setCookies) {
      set.push(...setCookies);
      if (setCookies.some(isSessionCookie)) sessionWritten = true;
    },
    seal(res) {
      // a document that streams has sent its headers before its last
      // component ran, and that one may ask: private from the start. One that
      // was drained to be kept is whole, and says for itself
      const streams = !kept && !res.headers.has("content-length") && (res.headers.get("content-type") ?? "").startsWith("text/html");
      if (!asked && !streams) return;
      res.headers.set("Cache-Control", "private, no-store");
      res.headers.set(PRIVATE_RENDER_HEADER, "1");
    },
  };
}
