// What t.rich renders a list of nodes in without a key warning: react's
// Fragment, set by the runtime that registers react, a plain array until then.
// Apart from messages.ts, which a page without messages does not ship
let Fragment: unknown = null;
export const fragment = () => Fragment;
export function registerFragment(given: unknown) {
  Fragment = given;
}
