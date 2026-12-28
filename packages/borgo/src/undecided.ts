// A question to borgo-framework/permissions that nobody answered, and what a
// request that needed the answer is told: on its own, since the router and the
// doors know it and an app that asks nothing takes none of the rest.

const UNDECIDED = Symbol.for("borgo.permissions.undecided");

/**
 * What `can` and `canEach` throw when nobody said no: the decision failed or
 * took too long, or Go was out of reach. Left alone it is the app's error
 * page, answered 503 with `Retry-After`. A page that can do without the
 * answer catches it:
 *
 *     try {
 *       mayEdit = await can("tasks.edit", id);
 *     } catch (error) {
 *       if (!(error instanceof PermissionUndecidedError)) throw error;
 *     }
 */
export class PermissionUndecidedError extends Error {
  readonly status = 503;
  constructor(readonly action: string) {
    super(`the permission ${JSON.stringify(action)} could not be decided`);
    this.name = "PermissionUndecidedError";
  }
  get [UNDECIDED]() {
    return true;
  }
}

// by its mark: a process may hold more than one copy of this module
export const isUndecided = (error: unknown): boolean => typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[UNDECIDED] === true;

// what an error that reached nobody's catch is answered as
export const errorStatus = (error: unknown): 500 | 503 => (isUndecided(error) ? 503 : 500);
export const errorText = (error: unknown): string => (isUndecided(error) ? "the server could not answer this now; retry in a moment" : "internal server error");
