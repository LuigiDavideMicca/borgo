// `import { can, denied, requires } from "borgo-framework/permissions"`: the
// app's own decision (//borgo:permit in api/), asked from a guard, a loader,
// an action or a server component. The decision is Go's: this file only
// carries the question, for the session Go itself stated on the request.
//
// An entry of its own, and refused by every bundle for a browser
// (permission-imports.ts): a check a browser runs is one its user can edit.

import type { Permissions } from "./index";
import type { Guard, GuardContext, RouteParamValues } from "./router";
import { permissionSlot, type PermissionAnswer, type PermissionScope } from "./permission-scope";
import { PermissionUndecidedError } from "./undecided";

export { PermissionUndecidedError } from "./undecided";

type Declared = keyof Permissions & string;
/** An action of the app's: a name `api/` declares with `borgo.NewAction` or `borgo.NewActionOn`. */
export type PermissionAction = [Declared] extends [never] ? string : Declared;

// what a question names besides the action: borgogen writes true for an action
// on one thing. In an app whose types were not generated yet, either will do
type On<A extends string, R> = A extends keyof Permissions ? (Permissions[A] extends true ? [resource: R] : []) : [resource?: R];
type Id = string | number;

const slot = permissionSlot();
// read by the server at every request: an app that never imports this file
// follows no request for it
slot.used = true;

function here(asked: string): PermissionScope {
  const scope = slot.current?.();
  if (!scope) {
    const why = slot.lost?.();
    if (why) throw new Error(`borgo-framework/permissions: ${asked}: ${why}`);
    throw new Error(
      `borgo-framework/permissions: ${asked} was asked outside a request - ask from a guard, a loader, an action or a server component, where there is somebody to ask about`,
    );
  }
  return scope;
}

// One kept and awaited where it is read may fail before that: whoever awaits
// it is told, and it is no unhandled rejection of the process's meanwhile
function kept<T>(asked: Promise<T>): Promise<T> {
  asked.catch(() => {});
  return asked;
}

async function decided(ask: () => Promise<PermissionAnswer>, action: string): Promise<boolean[]> {
  const answer = await ask();
  if (answer.undecided) throw new PermissionUndecidedError(action);
  return answer.allowed;
}

/**
 * Whether whoever made this request may do `action` - to the thing of that
 * id, for an action declared with `borgo.NewActionOn`. The app's decision, on
 * the server, for the session of this request. Anything that is not a yes is
 * `false`, an action nobody declared among them. When there is no answer - the
 * decision failed or took too long, Go does not answer - it throws a
 * `PermissionUndecidedError`: the error page, with a 503. In a part that
 * streams after the headers have left it is `false`. It is a promise: without `await` it is always truthy,
 * and the build refuses that (BORGO_E4158). The page that asked is private to its visitor.
 *
 *     {(await can("tasks.delete", task.id)) && <DeleteButton id={task.id} />}
 */
export function can<A extends PermissionAction>(action: A, ...resource: On<A, Id>): Promise<boolean> {
  return kept(decided(async () => here(`can("${action}")`).ask(action, [resource[0]]), action).then((allowed) => allowed[0] === true));
}

/** An action asked about one thing: declared with `borgo.NewActionOn`. */
export type PermissionActionOn = [Declared] extends [never] ? string : { [A in Declared]: Permissions[A] extends true ? A : never }[Declared];

/**
 * `can` about a list: an answer for each id, in their order, for one call to
 * Go - and one query, when the app wrote a `//borgo:permit-each`. One that
 * could not be decided makes it throw, as `can` does.
 *
 *     const may = await canEach("tasks.delete", tasks.map((t) => t.id));
 *     return { tasks: tasks.map((t, i) => ({ ...t, mayDelete: may[i] })) };
 */
export function canEach<A extends PermissionActionOn>(action: A, resources: readonly Id[]): Promise<boolean[]> {
  return kept(decided(async () => here(`canEach("${action}")`).ask(action, [...resources]), action));
}

/**
 * The answer to a request that may not: 401 when nobody is signed in, 403
 * when somebody is, 503 with `Retry-After` when it could not be decided, and
 * `null` when they may. For a loader or an action to return.
 *
 *     const no = await denied("tasks.delete", params.id);
 *     if (no) return no;
 */
export async function denied<A extends PermissionAction>(action: A, ...resource: On<A, Id>): Promise<Response | null> {
  const answer = await here(`denied("${action}")`).ask(action, [resource[0]]);
  if (answer.allowed[0] === true) return null;
  const [status, said] = answer.undecided ? [503, "unavailable"] : answer.session ? [403, "forbidden"] : [401, "unauthenticated"];
  return new Response(said as string, {
    status: status as number,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", ...(status === 503 ? { "Retry-After": "1" } : {}) },
  });
}

/**
 * A guard that asks: for `export const guard` of a page or a layout. Refused,
 * the request is answered 401 or 403 - 503 when nobody could say - and nothing behind the guard runs.
 *
 *     export const guard = requires("admin.open");
 *     export const guard = requires("projects.read", ({ params }) => params.id);
 */
export function requires<A extends PermissionAction>(action: A, ...resource: On<A, (ctx: GuardContext<any>) => Id>): Guard<any> {
  const of = resource[0] as ((ctx: GuardContext<RouteParamValues>) => Id) | undefined;
  return async (ctx: GuardContext<any>) => {
    const refused = await (denied as (action: string, resource?: Id) => Promise<Response | null>)(action, of?.(ctx));
    return refused ?? undefined;
  };
}
