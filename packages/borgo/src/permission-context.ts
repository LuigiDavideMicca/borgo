// What usePermissions() reads: a React context around a server page, and one
// around each component drawn to be kept. It belongs to the tree, and React
// puts it back for whatever is drawn, whoever's request goes on with it.
// Within one build of react-dom, that is: it leaves the values of the last
// part it drew where another build, or another renderer, reads them, and in a
// render an app starts itself they would be another visitor's. There nothing
// is read (request-store.ts, lost).
import type { Context, ReactNode } from "react";
import type { GivenPermissions } from "./permission-types";
import { csrfRuntime } from "./internal";
import { permissionSlot } from "./permission-scope";
import { lost } from "./request-store";

// one per process and per react, however many copies of this module there are
const slot = permissionSlot() as ReturnType<typeof permissionSlot> & { contexts?: WeakMap<object, Context<GivenPermissions | null>> };

function contextOf(runtime: NonNullable<ReturnType<typeof csrfRuntime>>): Context<GivenPermissions | null> {
  const made = (slot.contexts ??= new WeakMap());
  let context = made.get(runtime.react.createContext);
  if (!context) {
    made.set(runtime.react.createContext, (context = runtime.react.createContext<GivenPermissions | null>(null)));
    context.displayName = "usePermissions";
  }
  return context;
}

/** The context itself, for who must know that it is borgo's (navigation-server.ts); null where nobody asks. */
export function permissionsContext(): Context<GivenPermissions | null> | null {
  const runtime = slot.used ? csrfRuntime() : null;
  return runtime && contextOf(runtime);
}

/** The element as it is in an app that never imports borgo-framework/permissions. */
export function withPermissions(element: ReactNode, given: GivenPermissions): ReactNode {
  const runtime = slot.used ? csrfRuntime() : null;
  return runtime ? runtime.react.createElement(contextOf(runtime).Provider, { value: given }, element) : element;
}

export function readPermissions(): GivenPermissions {
  const why = lost();
  if (why) throw new Error(`usePermissions(): ${why}`);
  const runtime = csrfRuntime();
  let given: GivenPermissions | null = null;
  try {
    if (runtime) given = runtime.react.useContext(contextOf(runtime));
  } catch (error) {
    // react's own, with no component being drawn: it reads a property of null
    if (!(error instanceof TypeError)) throw error;
    throw new Error("usePermissions() was called where no component is being drawn: call it at the top of the component, before the first await, and keep what it returns");
  }
  if (!given) {
    throw new Error("usePermissions() was called outside of a server page (hydrate = false): a loader, an action and a guard are handed can, and a render of your own - an e-mail, a PDF - is given one as a prop");
  }
  return given;
}
