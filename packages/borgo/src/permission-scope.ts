// The server's half of borgo-framework/permissions: which request a question
// belongs to, what Go answered it, and what the answer does to caches. The
// design is docs/design/permissions.md.

import { ApiError, makeApiClient, type ApiClient } from "./api";
import { isUndecided } from "./undecided";

// undecided: one of them is a no for want of an answer, and the visitor can
// still be told so
export type PermissionAnswer = { allowed: boolean[]; session: boolean; undecided?: true };

export type PermissionScope = {
  // an answer for each resource; [undefined] for an action on nothing
  ask(action: string, resources: unknown[]): Promise<PermissionAnswer>;
  // an api call of this request answered with cookies
  changed(setCookies: string[]): void;
  // one that is no GET is sent, and may change who asks from now on; what this
  // returns is told when it is over, answered or given up on
  sending(): () => void;
  // the same of a //borgo:export function (go-call.ts), which may in a
  // request that changes things
  exported(): () => void;
  // an answer this request was given had asked in Go
  heard(): void;
  // the answer has a part that may still ask once its headers are gone
  // told: who asks after the headers has something of its own to show where nobody could decide (live-server.ts)
  late(told?: boolean): void;
  // a component threw, and the renderer closed the hole with a fallback
  broke(error: unknown): void;
  // the one of those that has to be the answer: a question nobody decided,
  // while the answer can still say so
  broken(): unknown;
  // the finished answer, private when it has to be
  seal(res: Response): void;
};

type Slot = {
  // borgo-framework/permissions was imported by something of the app's
  used: boolean;
  current: (() => PermissionScope | undefined) | null;
  // why there is none, where a page is being drawn and nobody can say whose
  lost?: () => string | null;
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
  // every Cookie header the browser may send once it has these lines
  jars: (set: string[]) => string[];
  warn: (line: string) => void;
  // borgo dev's overlay: a question that could not be decided is a mistake
  failed?: (error: Error) => void;
};

// an id is a string, or a number that is itself when it is written: one over
// 2^53 has lost digits before it came here, and would be about another thing
const idOf = (resource: unknown): string | null =>
  resource === undefined ? "" : typeof resource === "string" ? resource : typeof resource === "number" && Number.isSafeInteger(resource) ? String(resource) : null;
const kindOf = (value: unknown) => (Array.isArray(value) ? "an array" : typeof value === "number" ? `the number ${value}` : value === null ? "null" : `a ${typeof value}`);

// calls to Go one request has waiting at a time; what is asked meanwhile goes
// together in the next
const CALLS_AT_ONCE = 4;

// what Go refuses a question with for good: no //borgo:permit in the app, or a
// question that is none. Asked again it says the same
const forGood = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 400);

type Waiting = { action: string; resources: string[]; tell: (answer: PermissionAnswer) => void };

export function permissionScope(options: PermissionScopeOptions): PermissionScope {
  const { req, kept } = options;
  let asked = false;
  let late = false;
  let tells = false;
  let changes = 0;
  let moving = 0;
  // the headers are gone: from here on a question that is not decided is a no
  let left = false;
  let open = false;
  let broken: unknown;
  // worked out once for a change, not for each question
  let jars: string[] | null = null;
  const set: string[] = [];
  // the visitor left, or the front stopped waiting: it is over, whatever still runs
  const over = () => left || req.signal.aborted;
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

  const unanswered = (): { undecided?: true } => {
    if (tells ? req.signal.aborted : over()) return {};
    open = true;
    return { undecided: true };
  };

  const sending = () => {
    changes++;
    moving++;
    let over = false;
    return () => {
      if (over) return;
      over = true;
      changes++;
      moving--;
    };
  };

  let waiting: Waiting[] = [];
  let calls = 0;
  let gathering = false;

  // the questions of one turn of the loop are one call: a list whose rows
  // each ask is as cheap as canEach
  const question = (action: string, resources: string[]) =>
    new Promise<PermissionAnswer>((tell) => {
      waiting.push({ action, resources, tell });
      gather();
    });
  const gather = () => {
    if (gathering || calls >= CALLS_AT_ONCE || !waiting.length) return;
    gathering = true;
    setImmediate(() => {
      gathering = false;
      const turn = waiting;
      waiting = [];
      calls++;
      void send(turn).finally(() => {
        calls--;
        gather();
      });
    });
  };

  const send = async (turn: Waiting[]) => {
    // one question for each action, with every id once. A question about no id
    // stands alone: Go refuses it whole, and not the ones beside it
    const questions: Array<{ action: string; resources: string[] }> = [];
    const groups = new Map<string, { at: number; places: Map<string, number> }>();
    const placed = turn.map(({ action, resources }) => {
      const key = JSON.stringify([action, resources.includes("")]);
      let group = groups.get(key);
      if (!group) {
        groups.set(key, (group = { at: questions.length, places: new Map() }));
        questions.push({ action, resources: [] });
      }
      const { at, places } = group;
      return {
        at,
        places: resources.map((id) => {
          if (!places.has(id)) places.set(id, questions[at]!.resources.push(id) - 1);
          return places.get(id)!;
        }),
      };
    });
    // no longer than the visitor waits: go ends the decision with the page
    const api = makeApiClient(options.api, options.headers, undefined, options.retries, (url, init) => fetch(url, { ...init, signal: req.signal })) as unknown as (route: string, opts: { body: unknown }) => Promise<unknown>;
    try {
      const said = (await api("POST /__borgo/permit", {
        body: { questions, changes, ...(moving ? { moving: true } : {}), ...(set.length ? { cookies: (jars ??= options.jars(set)) } : {}) },
      })) as { answers?: unknown; session?: unknown } | undefined;
      const all = said?.answers;
      if (!Array.isArray(all) || all.length !== questions.length) throw new Error("go's answer is not one for each question");
      const allowed = questions.map(({ action, resources }, i) => {
        const one = all[i] as { allowed?: unknown; undecided?: unknown; why?: unknown } | null;
        // borgo dev alone says why; in production the line is in go's log
        if (typeof one?.why === "string") options.failed?.(new Error(`permission ${JSON.stringify(action)} was denied, not decided: ${one.why}`));
        if (!Array.isArray(one?.allowed) || one.allowed.length !== resources.length) throw new Error("go's answer is not one for each resource");
        // a yes is the word true and nothing else, and none that Go left open
        const open = new Set(Array.isArray(one.undecided) ? one.undecided : []);
        return one.allowed.map((it, place) => (open.has(place) ? undefined : it === true));
      });
      const session = said?.session === true;
      for (const [i, { at, places }] of placed.entries()) {
        const answers = places.map((place) => allowed[at]![place]);
        turn[i]!.tell({ allowed: answers.map((it) => it === true), session, ...(answers.includes(undefined) ? unanswered() : {}) });
      }
    } catch (error) {
      // nobody is there to be told
      if (!req.signal.aborted) undecided([...new Set(turn.map((one) => one.action))].join(", "), `${error instanceof Error ? error.message : String(error)} (is there a //borgo:permit in api/?)`);
      for (const one of turn) one.tell({ ...no(one.resources), ...(forGood(error) ? {} : unanswered()) });
    }
  };

  return {
    async ask(action, resources) {
      // before anything that can fail: a page is private for having asked,
      // whatever it was told
      asked = true;
      if (kept || req.signal.aborted) return no(resources);
      const ids = resources.map(idOf);
      const wrong = ids.indexOf(null);
      if (typeof action !== "string" || wrong !== -1) {
        undecided(String(action), typeof action !== "string" ? `the action is ${kindOf(action)}` : `the resource is ${kindOf(resources[wrong])}, and an id is a string or a whole number`);
        // go still says who asks: a denial is a 401 or a 403
        return { ...(await question("", [""])), ...{ allowed: no(resources).allowed } };
      }
      if (!ids.length) return { allowed: [], session: false };
      // (and once the answer has left, whether its request is over is Go's to say: a yes from before is no answer)
      if (!remembers || changes > 0 || over()) return question(action, ids as string[]);
      const key = JSON.stringify([action, ids]);
      let answer = answers.get(key);
      if (!answer) answers.set(key, (answer = question(action, ids as string[])));
      return answer;
    },
    changed(setCookies) {
      set.push(...setCookies);
      jars = null;
      changes++;
    },
    sending,
    exported: () => (remembers ? () => {} : sending()),
    heard() {
      asked = true;
    },
    late(told = false) {
      late = true;
      tells = told;
    },
    broke(error) {
      if (!left && isUndecided(error)) broken ??= error;
    },
    broken: () => broken,
    seal(res) {
      left = true;
      if (open && res.status === 503 && !res.headers.has("Retry-After")) res.headers.set("Retry-After", "1");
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
