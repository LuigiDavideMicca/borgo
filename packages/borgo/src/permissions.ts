// `import { requires, usePermissions } from "borgo-framework/permissions"`: the
// app's own decision (//borgo:permit in api/), asked from a guard or a server
// component. The decision is Go's: this file only carries the question, for
// the session Go itself stated on the request. A guard, a loader, an action
// and a route are handed can, canEach and denied (given-permissions.ts). The
// ones exported here find out whose request is running, and throw where that
// cannot be known. In two places nothing says that it cannot, and they answer
// about whoever runs them: a plain callback that another request calls back,
// and the effects of a renderer made with react-reconciler.
//
// An entry of its own, and refused by every bundle for a browser
// (permission-imports.ts): a check a browser runs is one its user can edit.

import type { Permissions } from "./index";
import type { Guard, GuardContext, RouteParamValues } from "./router";
import { permissionsOf, type GivenPermissions } from "./given-permissions";
import { readPermissions } from "./permission-context";
import { permissionSlot, type PermissionScope } from "./permission-scope";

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

const found = permissionsOf(here);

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
  return found.can(action, ...resource);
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
  return found.canEach(action, resources);
}

/**
 * `can`, `canEach` and `denied` for a server component: those of the page it
 * is drawn in, whoever goes on with the drawing. In a component given to
 * `keep`, those of what that one declares. As any hook, at the top of the
 * component and before the first `await`.
 *
 *     async function Task({ id }: { id: string }) {
 *       const { can } = usePermissions();
 *       const task = await load(id);
 *       return <li>{task.title} {(await can("tasks.delete", id)) && <DeleteButton id={id} />}</li>;
 *     }
 */
export function usePermissions(): GivenPermissions {
  return readPermissions();
}

/**
 * The answer to a request that may not: 401 when nobody is signed in, 403
 * when somebody is, 503 with `Retry-After` when it could not be decided, and
 * `null` when they may. For a loader or an action to return.
 *
 *     const no = await denied("tasks.delete", params.id);
 *     if (no) return no;
 */
export function denied<A extends PermissionAction>(action: A, ...resource: On<A, Id>): Promise<Response | null> {
  return found.denied(action, ...resource);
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
    // (a context written by hand has none to give)
    const ask = (ctx.denied ?? denied) as (action: string, resource?: Id) => Promise<Response | null>;
    const refused = await ask(action, of?.(ctx));
    return refused ?? undefined;
  };
}
