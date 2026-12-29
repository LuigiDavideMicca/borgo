# Design note: `can`, given and not looked up

Status: **built**, for 2.0, option A, all three steps (`given-permissions.ts`, `permission-context.ts` and `permission-calls.ts` in `packages/borgo/src`, `openRoute` in `permissions.go`). [Permissions](../permissions.md) says how it is used. The rest of this note is as it was approved; what was built otherwise, and why:

- **Plain functions, not getters.** Made around a function that finds the request's scope when a question is asked, they cost nothing until then, and a context may be spread or taken apart.
- **A route is given `can` and `canEach`, and no `denied`.** That one answers a `Response`, which a route may not return: it refuses with `throw refuse(403, "…")`. A question nobody could decide is the route's `503` with `Retry-After`.
- **The front names a route's request as it names a page's**, only in an app with a `//borgo:permit`: 128 random bits made in Go once everything in front of the route has let it through, sent to the render service alone, and taken back when its answer has come. A question needs that name and the key the two processes share, and is asked about whoever `borgo.Can(r, …)` would ask about there. A client's own `X-Borgo-Page` stops at the front, and the render service answers no route without the key.
- **An answer is not remembered once its request is over.** The first version gave a stashed `can` the yes it had been given while the page was drawn.
- **The guard against a `can` kept in a variable never costs a correct app anything.** Keeping one at the top of a module is a mistake of the app. No request marks a copy it does not run in: otherwise a page that draws an e-mail with the `can` it was given, or that waits in a batch, empties the component cache for everybody, and so does any visitor who opens it. That was built, and measured: 120 draws where 10 are right.
- **A `can` asked inside a kept component it was not given to marks that copy, and answers.** It answered there from what its page remembered, with no call anybody could see, and one visitor's yes was kept for all. Now the refusal is written on the copy before anything is asked, and nothing takes it away, so a catch does not keep it. The question is still answered, for the request the `can` came with and outside of the component's context, since it may be the callback of a correct page that this component happened to run: thrown there, it was that page's 500.
- **What is not seen**: a component that waits for a plain callback which another request runs, and which asks with a `can` from a variable. To JavaScript it is a batch as any other, and the copy is kept with that answer. The same of a page with `revalidate`: only the request that runs the callback is private. [permissions.md](../permissions.md) says so.
- **The `can` of a kept component ends with its drawing**: finished, failed or given up on, it says no and asks nobody. That of a request ends too when its visitor leaves or the front stops waiting. The one of a kept component does not: the drawing goes on, for the copy and for those who wait for it.
- **`usePermissions()` refuses a render that is nobody's**, as `can` does, before it reads anything. Another build of `react-dom` than the page's reads the same field of a React context, where the page drawn last - another visitor's - may have left its value: a component that rendered a tree of its own was answered with it. React's context alone was not the guarantee this note took it for.
- **The build reads `api/*.ts`** for `BORGO_E4158`, which it had left out. [What is followed and what is not](../permissions.md#a-question-has-to-be-awaited).
- **A `can` that is written as JSON is said**, once, wherever it happens and not in `borgo dev` alone.

## Why

`import { can } from "borgo-framework/permissions"` names nobody. When it is called, borgo looks up which request is running, from the async context and from the render in progress. In four rounds of review every wrong answer came from that lookup. It now refuses wherever React says that the context is not to be trusted, and two places are left where nothing says so ([what cannot be detected](component-cache.md)):

- a plain callback that another visitor's request runs, `batch.then(() => can("x"))`;
- an effect or a lifecycle method of `@react-pdf/renderer`, `ink` or another renderer made with `react-reconciler`.

A function made for one request has no such places: it says whose it is, whoever calls it. `api` and `session` are already handed over so, to a loader and to a [kept component](component-cache.md).

## What is handed over

Three functions, `can`, `canEach` and `denied`, with the types they have today. They are bound to the request's scope: the one that exists now, with its remembered answers, its budget, what it does to caches, and its no once the request is over.

| Where | Today | Proposed |
| --- | --- | --- |
| Loader of a page, a layout or a slot | imported | `loader({ api, can, canEach })` |
| Action, named or not | imported | `action({ request, denied })` |
| Guard | `requires("x")`, or imported | `requires("x")` unchanged, and it asks through its context; `guard({ can })` |
| Kept component | imported, answers what `can:` declares | `keep(name, { can: [...] }, (props, { can }) => …)`, same rule |
| Server component | imported | `const { can } = usePermissions()` |
| Route in `api/*.ts` | none: the imported one throws there | `handler({ input, can })`, step 3 |
| Go | `borgo.Can(r, …)` | unchanged: it is given `r` |

```tsx no-check
export const guard = requires("tasks.list");

export async function loader({ api, canEach }: LoaderContext) {
  const { tasks } = await api("GET /api/tasks");
  const may = await canEach("tasks.delete", tasks.map((t) => t.id));
  return { tasks: tasks.map((t, i) => ({ ...t, mayDelete: may[i] })) };
}

export async function action({ request, api, denied }: ActionContext) {
  const id = String((await request.formData()).get("id"));
  const no = await denied("tasks.delete", id);
  if (no) return no;
  await api("DELETE /api/tasks/{id}", { params: { id } });
}
```

They are getters on the context, as `country` is on a shared render: one that is not read makes nothing.

## A server component

A component has no context argument, and `react-dom` passes it none. What React does hand down is a React context, and it belongs to the tree, not to whoever runs the code. borgo puts a provider around the page, and the hook reads it:

```tsx no-check
import { usePermissions } from "borgo-framework/permissions";

async function Task({ id }: { id: string }) {
  const { can } = usePermissions(); // before the first await, as any hook
  const task = await load(id);
  return <li>{task.title} {(await can("tasks.delete", id)) && <DeleteButton id={id} />}</li>;
}
```

Tried with a throwaway test on React 19.3.1, with borgo's renderer and with `react-dom/server`, an app's `AsyncLocalStorage` beside it and another visitor's request settling what the component waits for. Both renderers did the same:

| Case | Answer |
| --- | --- |
| `can` called after the foreign wait | its own visitor's |
| `can` called in a plain callback the other visitor runs | its own visitor's: the first gap above |
| `usePermissions()` after an `await` | throws; React's words are poor (`null is not an object`), so the hook says it better |
| `usePermissions()` in a render the component starts itself | throws, nobody is around it. Its `can` may be handed to that tree as a prop, and answers for the page's visitor |

Handing `can` down as a prop, from server component to server component, is fine, and is how a PDF's or an e-mail's document gets it. An effect of `react-pdf` that calls it asks about the right visitor: the second gap.

**In a kept component** the fill's own provider stands in place of the page's, so a component inside it that calls `usePermissions()` gets the fill's: an action that is not in `can:` refuses the copy, as now. A `can` of the page cannot be handed in as a prop: a function is no key, and is refused already.

**In a client component** nothing changes. The import is refused in browser code (`BORGO_E4157`), and a `can` passed as a prop to a `"use client"` component is a function and does not cross (`BORGO_E4151`). On a page that hydrates, a loader that returns `can` itself would lose it silently as its data is written: `borgo dev` should name it. The answer goes as a prop, as today.

## The imported `can` stays

As a convenience for a helper deep in the code, with its limit written where it is documented: *it finds out whose request is running. Where borgo sees that it cannot know, it throws. In a callback another request runs, and in the effects of a renderer of your own, it cannot see that, and answers about whoever runs it. Where you are given one, use that.* The docs show the given one in every example.

Removing it is possible, as 2.0 is not out, and would close both gaps for permissions. I do not recommend it: `requires` and helpers of apps lean on it, and it fails closed everywhere but in those two places. Both stay open anyway for `cache()` and for an app's own `AsyncLocalStorage`.

## Steering people to the given one

- **Types**: only by presence, `can` completes in the context. TypeScript cannot forbid the import in one place and allow it in another.
- **`borgo check`**: a notice, never an error, where an imported question is asked in the body of an exported `loader`, `action`, `guard`, a `keep` component or a route's handler: *you are given this one*. In a function that is not one of these it says nothing.
- **`BORGO_E4158` has to follow the given ones too**, or the change makes things worse: `if (!can("x"))` with a `can` from the context lets everybody in, and today's check follows the import alone. It would follow the names destructured from the first argument of `loader`, `action`, `guard` and a route's handler, from the second of `keep`'s component, from `usePermissions()`, and `ctx.can`. A `can` received as an argument by a helper of one's own is not seen, as an imported one kept in an object is not today.

## Cost

- **Browser**: no byte. The hook is in an entry no bundle takes.
- **An app without `//borgo:permit`**: three functions on the context of each loader, and no scope. The provider is placed only when something imported `borgo-framework/permissions`.
- **An app that asks**: no more questions than now. With 1,000 components in a page, a provider around it is inside the noise of the measurement (3.41 and 3.44 ms with `react-dom`, 2.17 and 2.16 with borgo's renderer; medians of 179 renders on a busy PC).
- **Code**, estimated: 110 lines in `permissions.ts`, `util.ts`, `server.ts` and `keep-server.ts`, 70 in `permission-calls.ts`, 25 in `testing.ts`, 60 of Go for the routes, and some 300 of tests.

## What breaks

For who follows the 2.0 docs as they are, nothing: every example keeps running with the answers it gives now. Three things are seen:

- A test that writes a `LoaderContext` by hand no longer type-checks without the three members, as happened with `guarded`. `loaderContext()` of `borgo-framework/testing` gives them, from a new `can: { "tasks.delete": true }`; one the test did not state throws and names it, as `api` does.
- `borgo check` prints notices on those examples.
- `BORGO_E4158` starts to read more files. An app that has its own `can` in those same places, from its own context, is told only if the name comes from borgo's.

## The alternatives

| | For | Against |
| --- | --- | --- |
| **A. The context, and a hook for components** | One rule, given everywhere; holds in both renderers | A hook must come before the first `await` |
| **B. `can` as a prop of the page's component** | No hook | Collides with the loader's own keys, and has to be carried through every layout, slot and component |
| **C. The context only; components get answers from the loader** | Smallest, some 100 lines less | A server page that asks where it draws, which is what server components are for, is left with the imported one and its gaps |

## Steps

1. The three on the context of guards, loaders and actions; `requires` through them; `BORGO_E4158` and `testing.ts` in the same change.
2. `usePermissions()` and its provider, the kept component's included; the notice of `borgo check`; the docs.
3. Routes in `api/*.ts`: the front must open the request for questions, as it does for a page, before it hands it over. `permit=` on the route already covers the common case, so this may wait.

Tests that must be red without it: each line of the table above under both renderers, two visitors at once, a given `can` after its request is over (no), on a shared copy (no, and no copy kept), after an action that signs out, and `if (!can())` refused by the build at each place it is given.

## Decisions

1. **Option A?** Recommended: yes.
2. **Keep the imported `can`?** Recommended: yes, as the convenience described, out of the examples.
3. **Steps 1 and 2 in 2.0, step 3 after?** Recommended: yes. Contexts and docs are cheapest to change before the release.
