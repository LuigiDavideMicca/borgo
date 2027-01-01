// The types of a question, and nothing else: an app's own code reaches them
// through the context of its loaders, also where it is checked for a browser,
// without the types of node the rest of the permissions is written with.
import type { Permissions } from "./index";

type Declared = keyof Permissions & string;
/** An action of the app's: a name `api/` declares with `borgo.NewAction` or `borgo.NewActionOn`. */
export type PermissionAction = [Declared] extends [never] ? string : Declared;
/** An action asked about one thing: declared with `borgo.NewActionOn`. */
export type PermissionActionOn = [Declared] extends [never] ? string : { [A in Declared]: Permissions[A] extends true ? A : never }[Declared];

// what a question names besides the action: borgogen writes true for an action
// on one thing. In an app whose types were not generated yet, either will do
export type On<A extends string, R> = A extends keyof Permissions ? (Permissions[A] extends true ? [resource: R] : []) : [resource?: R];
export type Id = string | number;

export type GivenPermissions = {
  /** Whether this visitor may do the action. The same as `can` of `borgo-framework/permissions`, for the request it is handed with. Await it. */
  can<A extends PermissionAction>(this: void, action: A, ...resource: On<A, Id>): Promise<boolean>;
  /** `can` about a list: an answer for each id, in their order. */
  canEach<A extends PermissionActionOn>(this: void, action: A, resources: readonly Id[]): Promise<boolean[]>;
  /** The 401, 403 or 503 to return to who may not, `null` to who may. */
  denied<A extends PermissionAction>(this: void, action: A, ...resource: On<A, Id>): Promise<Response | null>;
};
