import { CsrfField, type ActionContext, type LoaderContext } from "borgo-framework";

// what ran, for /probe to say: a loader or an action that ran without its guard is counted here
const counts = ((globalThis as { __routesCounts?: { loads: number; actions: number } }).__routesCounts ??= { loads: 0, actions: 0 });

export async function loader({ guarded }: LoaderContext) {
  counts.loads++;
  return { name: guarded.user ?? "nobody" };
}

export async function action({ guarded }: ActionContext) {
  counts.actions++;
  return { saved: guarded.user ?? "nobody" };
}

export default function Account({ name, actionData }: { name: string; actionData?: { saved: string } }) {
  return (
    <>
      <h1>Account of {name}</h1>
      {actionData ? <p id="saved">saved by {actionData.saved}</p> : null}
      <form method="post">
        <CsrfField />
        <button id="save">Save</button>
      </form>
    </>
  );
}
