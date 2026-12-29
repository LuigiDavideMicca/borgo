// can, canEach and denied, of one request: made around its scope, so they
// answer for it whoever runs them and whenever, and look nothing up. What a
// guard, a loader, an action, a kept component and a route are handed, and
// what borgo-framework/permissions asks through once it has found out whose
// request is running. Apart from that entry, whose import says that the app
// asks by itself (permission-scope.ts, `used`).
import type { can, canEach, denied } from "./permissions";
import type { PermissionAnswer, PermissionScope } from "./permission-scope";
import { PermissionUndecidedError } from "./undecided";

export type GivenPermissions = {
  /** Whether this visitor may do the action. The same as `can` of `borgo-framework/permissions`, for the request it is handed with. Await it. */
  can: typeof can;
  /** `can` about a list: an answer for each id, in their order. */
  canEach: typeof canEach;
  /** The 401, 403 or 503 to return to who may not, `null` to who may. */
  denied: typeof denied;
};

// One kept and awaited where it is read may fail before that: whoever awaits
// it is told, and it is no unhandled rejection of the process's meanwhile
function kept<T>(asked: Promise<T>): Promise<T> {
  asked.catch(() => {});
  return asked;
}

const decided = ({ undecided, allowed }: PermissionAnswer, action: string): boolean[] => {
  if (undecided) throw new PermissionUndecidedError(action);
  return allowed;
};

// A loader of a page that hydrates returns data, written as JSON: a function in
// it is dropped without a word, and the component would find no can there
let told = false;
function toJSON() {
  if (!told) console.warn("borgo: can, canEach or denied is in what a loader, an action or a route returns, and is written as JSON for the browser: a function is left out of it. Return its answer: { mayDelete: await can(...) }");
  told = true;
}

/** `scope` is asked for with each question, by the words of the call: it may throw, and then nobody is asked. */
export function permissionsOf(scope: (asked: string) => PermissionScope): GivenPermissions {
  const ask = async (asked: string, action: string, resources: unknown[]) => scope(`${asked}("${action}")`).ask(action, resources);
  const given = {
    can: (action: string, resource?: unknown) => kept(ask("can", action, [resource]).then((answer) => decided(answer, action)[0] === true)),
    canEach: (action: string, resources: readonly unknown[]) => kept((async () => decided(await ask("canEach", action, [...resources]), action))()),
    denied: async (action: string, resource?: unknown): Promise<Response | null> => {
      const answer = await ask("denied", action, [resource]);
      if (answer.allowed[0] === true) return null;
      const [status, said] = answer.undecided ? [503, "unavailable"] : answer.session ? [403, "forbidden"] : [401, "unauthenticated"];
      return new Response(said as string, {
        status: status as number,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", ...(status === 503 ? { "Retry-After": "1" } : {}) },
      });
    },
  };
  for (const one of Object.values(given)) Object.assign(one, { toJSON });
  // (typed by the actions the app declares, where they are written)
  return given as unknown as GivenPermissions;
}

/** Of a context made with nobody to ask: a question of it throws. */
export const nobodysPermissions = (_?: Request): GivenPermissions =>
  permissionsOf((asked) => {
    throw new Error(`borgo-framework/permissions: ${asked} was asked of a context nobody answers for`);
  });
