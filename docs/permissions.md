# Permissions

New in 2.0. One function of your app decides who may do what, and every place that has to know asks it: an API route, a page's guard, a server component, a form action, a loader. The decision is taken in Go, for the session of the request, and never in the browser.

borgo brings the question and the doors. It has no roles, no tables and no rule language: your function reads whatever your app has.

## The decision

```go no-check
package api

import (
	"context"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// what can be done, each declared once
var (
	ListTasks  = borgo.NewAction("tasks.list")
	DeleteTask = borgo.NewActionOn("tasks.delete") // asked about one task
)

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	me, signedIn := borgo.SubjectAs[Me](who)
	if !signedIn {
		return false, nil
	}
	switch action {
	case ListTasks:
		return true, nil
	case DeleteTask:
		owner, err := ownerOf(ctx, resource)
		return owner == me.UserID, err
	}
	return false, nil
}
```

borgogen finds the function by its directive and the actions by their declarations, and registers both in `api/borgo.gen.go`. An action is a package-level variable of `api` with its name written as a string literal; there is one `//borgo:permit` function in an app.

- `who` is the session the request carries. `borgo.SubjectAs[T]` reads it as `borgo.GetSession[T]` does, and `who.SignedIn()` says whether there is one.
- `resource` is the id of the thing an action declared with `NewActionOn` is about, and `""` for one declared with `NewAction`. It comes from the address or the caller: look it up, do not trust it.
- `who.Site()` and `who.Host()` say which [site](sites.md) the request is for and under which of its names, as the Go front decided from `sites.ts`. Decide by `Site()`: a site has aliases, and `Host()` is whichever of them the visitor used. Both are `""` in an app without `sites.ts`: there nothing says which names are the app's, and borgo does not repeat one only the client wrote.
- `who.Tenant()` is the ID of the [tenant](tenancy.md) the request is for, `""` in an app without tenants. An id in a role table is only half a key there: an administrator is one of a tenant.
- The function is **not given the request**, and `ctx` holds **none of the values** `api/middleware.go` put on it, at any door: a page's question and an API route's have been through different code, and a decision that read one would answer them differently. What it needs is in the session, or it loads it. Under `borgo dev` the log says when a decision reads a value that was kept from it.
- `ctx` ends when the visitor leaves, and after `BORGO_PERMISSION_TIMEOUT` (`5s`). Hand it to the queries. **It carries none of the values your middleware put in the request's context**: a page's question could not have them all, and a rule such as "refuse when `ctx.Value(suspended)` is set" would refuse nobody. Put what the decision needs in the session, or load it there. Reading one is logged, once for each route.
- Your function is run for several questions at the same time, up to 16 for one request, as handlers are.
- Nothing but a clean yes lets anybody in. An error (whatever the boolean beside it says), a panic and no answer in time are **undecided**: the visitor is told to come again, not that he may not ([below](#when-nobody-could-decide)). An action nobody declared, or a resource missing where one is needed, is a no. Each is logged as `permission … was denied, not decided`, with the route and the reason; `borgo dev` also shows it as an error of the page.

## At each door

| Where | Write | Refused | Undecided |
| --- | --- | --- | --- |
| An API route | `//borgo:route DELETE /api/tasks/{id} permit=DeleteTask on=id` | 401 with no session, 403 with one; the handler does not run | 503 |
| Inside a handler | `borgo.Can(r, DeleteTask, id)` | `false` | `false`; `borgo.Decide` says which |
| A page, or every page under a layout | `export const guard = requires("tasks.list")` | 401 or 403; no loader, action or slot runs | 503 |
| A guard, a loader, an action, a server component, a [kept one](api-reference.md#borgo-frameworkkeep), a [route in TypeScript](typed-bridge.md#routes-in-typescript) | `await can("tasks.delete", id)` | `false` | throws: the error page, 503 |
| The same, about a list | `await canEach("tasks.delete", ids)`, or `borgo.CanEach(r, DeleteTask, ids)` in Go | `false` in its place | throws; in Go `false` in its place |
| A guard, a loader or an action, as an answer | `await denied("tasks.delete", id)` | the 401 or 403 to return; `null` when allowed | the 503 to return |

A page with all of them. The guard decides who sees it, the component which buttons are drawn, the action who may delete:

```tsx no-check
// pages/tasks.tsx
import { CsrfField, redirect, useApi, type ActionContext } from "borgo-framework";
import { requires, usePermissions } from "borgo-framework/permissions";

export const hydrate = false;

export const guard = requires("tasks.list");
// about one thing: the id comes from the address
// export const guard = requires("tasks.delete", ({ params }) => params.id);

async function Tasks() {
  const api = useApi();
  const { canEach } = usePermissions(); // both hooks before the first await
  const tasks = (await api("GET /api/tasks")).tasks ?? [];
  // one question for the list
  const may = await canEach("tasks.delete", tasks.map((t) => String(t.id)));
  return (
    <form method="post">
      <CsrfField />
      <ul>
        {tasks.map((t, i) => (
          <li key={t.id}>
            {t.title} {may[i] && <button name="id" value={t.id}>Delete</button>}
          </li>
        ))}
      </ul>
    </form>
  );
}

export async function action({ request, api, denied }: ActionContext) {
  const id = String((await request.formData()).get("id"));
  const no = await denied("tasks.delete", id);
  if (no) return no;
  await api("DELETE /api/tasks/{id}", { params: { id } });
  return redirect("/tasks");
}

export default () => (
  <main>
    <h1>Tasks</h1>
    <Tasks />
  </main>
);
```

`can`, `canEach` and `denied` are **handed over**: they are members of the context of a guard, a loader and an action, of the second argument of a component made with `keep`, and, `can` and `canEach` alone, of what a route in `api/*.ts` is given. Each is made for one request and answers for it, whoever runs it. When that request is over - answered, left by its visitor, or given up on by the front - it is a no; so is the one of a kept component once that has been drawn. Asked inside a [kept component](api-reference.md#borgo-frameworkkeep) it was not given to, it answers its own request, and that copy is not kept, for it may hold one visitor's answer ([BORGO_E4210](errors.md#borgo_e4210)).

**The `can` you are given is for the request it came with.** Pass it on: to a helper, to an e-mail or a PDF you render, to the callback of a batch. Do not keep it in a variable of a module. There another visitor's page finds it, and is told what *this* visitor may do for as long as this request is open. Where that page keeps a copy, borgo sees it if the question is asked inside the copy, and not if a callback asks it that runs outside, in whatever request settles the batch: it looks the same as a correct one, so the copy is kept with that answer in it.

A page with `revalidate`, or a kept component, that settles a batch other pages wait in runs their callbacks, and is not kept that time. That is of a batch that keeps a list of functions and calls them. One that gives each page a promise runs nothing of theirs: what follows an `await` goes on in its own request.

### In a component, and in a loader

A component of a [server page](pages-and-routing.md#server-pages) takes `can` and `canEach` with the hook `usePermissions()`, as `Tasks` does above. For one thing:

```tsx no-check
async function EditLink({ id }: { id: string }) {
  const { can } = usePermissions(); // before the first await, as any hook
  return (await can("tasks.edit", id)) ? <a href={`/tasks/${id}/edit`}>Edit</a> : null;
}
```

It reads who the page is drawn for from React's tree, so it answers in a component of a page with `hydrate = false` and nowhere else: called after an `await`, in a page that hydrates, or in a render you start yourself, it throws. It is never called in a callback: `batch.then(() => usePermissions())` is run by whoever settles the batch, and in another visitor's page it answers with the `can` of that visitor. Take `can` at the top of the component, and use it in the callback. A document of your own - an e-mail, a PDF - is given `can` as a prop, and that one answers for the page's visitor inside it too, in an effect as well. In a component that is [kept](api-reference.md#borgo-frameworkkeep) the hook answers what its `can:` declares, as the one it is given.

A page that hydrates cannot ask while it is drawn: its components run in the browser too. There the loader asks, and hands the answers on with the data:

```tsx no-check
export async function loader({ api, canEach }: LoaderContext) {
  const tasks = (await api("GET /api/tasks")).tasks ?? [];
  const may = await canEach("tasks.delete", tasks.map((t) => String(t.id)));
  return { tasks: tasks.map((t, i) => ({ ...t, mayDelete: may[i] })) };
}
```

A route in TypeScript asks as `borgo.Can(r, …)` does in a Go handler: about whoever `permit=` would have asked, before and beside it.

```ts no-check
export const readNote = route("GET /api/notes/{id}", {
  async handler({ params, can }) {
    const note = await db.note(params.id);
    if (!note) throw refuse(404, "no such note");
    return { ...note, mayEdit: await can("notes.edit", params.id) };
  },
});
```

### The one you import

`can`, `canEach` and `denied` are exports of `borgo-framework/permissions` too, for a helper deep in the code that nobody hands one to. That one has to find out whose request is running. Where borgo sees that it cannot know, it throws ([BORGO_E4213](errors.md#borgo_e4213)). In two places nothing says so, and **it answers about whoever runs it**: a plain callback that another visitor's request calls back, `batch.then(() => can("x"))`, and the effects of a document drawn by `@react-pdf/renderer`, `ink` or another renderer made with `react-reconciler`. The one you are given has neither gap: where you are given one, use that, or pass it to the helper. `borgo check` notes an imported question in a loader, an action, a guard, a kept component or a route, and counts it as nothing.

The names are typed. `can("tasks.delte", id)` and `can("tasks.delete")` without its id fail `tsc`, from the `Permissions` interface borgogen writes in `.borgo/api-types.d.ts`.

### A question has to be awaited

`can` answers a promise, and a promise is truthy: `if (!can("x")) return no` lets everybody in, and `rows.filter((r) => can("x", r.id))` keeps every row. TypeScript accepts both. `borgo build`, `borgo dev` and `borgo check` refuse them with [BORGO_E4158](errors.md#borgo_e4158): a promise read as a yes, a list of answers read as one yes, an answer nobody reads, a question in an async `forEach` callback, and one asked as a module loads. It follows the one you import and the ones you are given.

```tsx no-check
if (await can("tasks.list")) …                                 // one
const [a, b] = await Promise.all([can("x"), can("y")]);        // two at once: read each
const may = await canEach("tasks.delete", ids);                // a list: read by place
const p = can("x"); …; if (await p) …                          // asked early, awaited where it is read
```

A promise handed to a function, `use()`, or a prop of a component is theirs to await. **A function that asserts awaits nothing**: `invariant(can("x"))` and `assert.ok(can("x"))` always pass, because a promise is truthy. Those of `node:assert`, `invariant` and `tiny-invariant` are refused; one of your own by that name is not seen. Write `invariant(await can("x"))`. What is followed, and what is not:

| Followed | Not followed |
| --- | --- |
| The import, under any name, and `import * as` | The import, exported again from a module of yours |
| The first argument of an exported `loader`, `action` or `guard` of `pages/`, and of each function of `actions` - a declaration, a `const`, `export { x as loader }` | One that a wrapper makes: `export const loader = withUser(async ({ can }) => …)`, unless the argument has its type |
| The second argument of the component given to `keep()`, what the `handler` of a `route()` is given, and what `usePermissions()` returns | The same, when the function comes from another file |
| Anywhere, an argument with one of borgo's types: `LoaderContext`, `ActionContext`, `GuardContext`, `KeepContext`, `RouteContext`, `GivenPermissions`, also inside `Pick<…>` or `&`, and a `type` or an `interface … extends` of the same file made of one; and what is written `: Guard` or `: Actions` | An argument of a helper with no type, or with one another file of yours makes; `import("borgo-framework").LoaderContext` written in place |
| `{ can }`, `{ can: may }`, `{ ...rest }`, `ctx.can(…)`, `const { can } = ctx`, `const c = ctx` | `ctx` or `can` in an object, an array or a class; `ctx["c" + "an"]`; `let can; can = ctx.can` |
| A function of the same file that returns a question: `const isAdmin = () => can("admin.open")` | A function of **another** file that does |
| | A promise assigned to a variable declared earlier, and an answer that is read and not acted on |

Give a helper's argument its type, `{ can }: Pick<LoaderContext, "can">`, and it is on the left.

### A list in one query

`canEach` and `borgo.CanEach` are one call, and by default one run of your function for each id. So are the `can()` of a page that are asked at the same moment: rows that each ask for themselves cost one call to Go, not one each. When that is one query too many, write the same decision for many beside the first:

```go no-check
//borgo:permit-each
func PermitEach(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) ([]bool, error) {
	// one answer for each resource, in their order; an error, or another number of answers, denies them all
}
```

It is asked for two ids or more. **They need not come from one `canEach`:** two components that each ask `can("tasks.delete", …)` at the same moment are a list too, so which of the two functions answers a `can` depends on what else the page asks just then. When the list form fails, each id is asked of the first function, within the same time, and only the ones that fail there are undecided; if the first sixteen all fail the rest is not asked. The rules are then written twice: `borgotest.Allowed` and `Denied` ask both and fail when they differ, and `borgo dev` asks both about the first few ids and logs when they do. One request may ask for a thousand decisions, a page's and its API calls' together (`BORGO_PERMISSION_MAX`, `0` for no ceiling), and past that every answer is a no; a list under `//borgo:permit-each` counts as one. The decisions of one request may take ten seconds together (`BORGO_PERMISSION_BUDGET`), so ten that hang are not ten times `BORGO_PERMISSION_TIMEOUT`. An open event stream or websocket has neither ceiling: each of its questions has the timeout alone.

**Hiding a button is not a check.** A visitor can call `DELETE /api/tasks/7` without your page. Put `permit=` on the route; the `can()` in the page is for what the page shows.

### When nobody could decide

The store was down, the decision failed or panicked, it took longer than [its time](#a-list-in-one-query), Go was out of reach, or `api/middleware.go` could not say in time who asks now. That is no refusal, so the answer is a `503` with `Retry-After: 1`. It does not say why; the log does. Like every answer that asked it is `private, no-store`, and neither the page cache nor a CDN keeps it.

`can` and `canEach` throw a `PermissionUndecidedError`. Left alone, it is `pages/_500.tsx` with the status 503, for a loader, an action, a slot and a component alike; in a route of `api/*.ts` it is a `503` with `Retry-After`. A page that can do without the answer catches it:

```tsx no-check
import { PermissionUndecidedError, usePermissions } from "borgo-framework/permissions";

async function EditLink({ id }: { id: string }) {
  const { can } = usePermissions();
  try {
    if (await can("tasks.edit", id)) return <a href={`/tasks/${id}/edit`}>Edit</a>;
  } catch (error) {
    if (!(error instanceof PermissionUndecidedError)) throw error;
  }
  return null;
}
```

**In a part that streams** after the page's headers have left, a status can no longer be changed: there the answer is `false`, and logged. A [live part](kept-components.md) of a kept page shows its fallback instead.

In a Go handler `borgo.Can` has only yes and no. One that answers a refusal by itself asks with `Decide`, or puts `permit=` on the route:

```go no-check
may, err := borgo.Decide(r, EditTask, id)
if errors.Is(err, borgo.ErrUndecided) {
	w.Header().Set("Retry-After", "1")
	borgo.Error(w, http.StatusServiceUnavailable, "unavailable")
	return
}
```

A page whose component or loader calls such a route is told by `api` as of any other 503: an `ApiError`, and the page's own error is a 500 unless a loader says otherwise.

What a client can bring about at will stays a no, or anybody could make a page look broken: cookies that leave it open who asks, and more questions than a request may ask. The second is also a mistake of the page's, which asking again would only repeat.

### Sending a visitor to sign in

`requires` answers 401. To redirect instead, write the guard with the `denied` it is given:

```tsx no-check
export const guard: Guard = async ({ url, denied }) => {
  const no = await denied("tasks.list");
  if (no?.status === 401) return redirect(`/login?next=${encodeURIComponent(url.pathname)}`);
  return no ?? undefined; // a 403, or the 503 of a question nobody answered
};
```

### In the browser

`borgo-framework/permissions` in anything that is bundled for a browser fails the build with [BORGO_E4157](errors.md#borgo_e4157), naming the file. A client component is given the answer as a prop: `can` itself is a function and does not cross. Do not give it the protected content as well: what stands between the tags of a client component is sent whether or not it is drawn, so `<Gate open={await can("x")}><Secret /></Gate>` sends the secret. Write `{(await can("x")) && <Secret />}` in the server component.

## Which session is asked about

The one the Go front verified on this request: signature, expiry and [`CheckSession`](auth-and-sessions.md#revoking-sessions). A session that `api/middleware.go` put there with `borgo.WithSession` counts, so "view as" holds in the pages too. No header or field a browser sends is read.

**After a change, it is whoever this request would be if it were made again.** From the moment the page sends an API call that may change who asks - it is no `GET`, or it answers with a cookie - the questions that follow are about whoever would arrive if the same request came in now: the same method, address and headers, the cookies as they are now, and no body. Your `CheckSession` and your `api/middleware.go` say who that is, by running again. The rule: within one response nobody has a right that neither the request they made, nor the same one made now, would have. Where that cannot be told the answer is no, and the log says why (where the middleware failed, or was too slow to say, nobody decided: a 503):

- `api/middleware.go` answers by itself instead of handing the request on.
- **A cookie of your own that says who is signed in** is written over one the browser had sent. A browser never says the `Path` and `Domain` of what it sends, so whether the new one replaces the old or stands beside it is unknown; both are tried, and unless they are the same person nobody is. A client that sends one name more than eight times is told no as well. Name it with the prefix `__Host-`, or use `borgo.SetSession`, whose cookie is always one. A cookie for another path or another host changes nothing here, as in a browser, and `Secure` over what looks like plain `http` counts as unknown: behind a proxy, set [`BORGO_TRUSTED_PROXIES`](deploy.md).
- The browser's public suffix list is not consulted: a cookie written for `Domain=co.uk`, which a browser drops, is taken for one it holds.

`ctx.session` and `locals` of a loader are not read again: they are what the request came with.

**A middleware that does more than decide who asks** runs once more for each change. borgo's own `Limit` does not count that run. For yours, ask `borgo.IsReplay`: it is true only there, and no client can make a request that has it.

```go no-check
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !borgo.IsReplay(r) {
			audit(r)       // a line in the audit log, a counter, a limit of your own
			rotate(w, r)   // a token that is good for one use
		}
		next.ServeHTTP(w, r)
	})
}
```

A token spent by the request itself cannot be spent again: on a replay, recognise the visitor by what the token had already told you, or hand the request on as it is and the question is about whoever the session says. What a replay writes, cookies included, goes nowhere.

An answer is remembered for the rest of one `GET`, until such a change, so asking the same thing in five components is one call. A request that is no `GET` remembers nothing. Nothing is remembered between requests.

**Ask inside the request.** A question asked after its page was answered - from a timer, or work started and not awaited - is a no, logged. Work that several requests share (a cached promise, a batching loader) must not ask while it runs: it belongs to the request that started it, and as long as that one is open the answer is about its visitor. Ask first, and share what does not depend on who asks.

## Caches

A page or an `/api` answer that asked is its visitor's alone. `Cache-Control` becomes `private, no-store`, over whatever a handler or `middleware.ts` set, and `Expires` and the headers CDNs read are removed (every `…-Cache-Control`, `Surrogate-Control`, cache tags). A page whose component or loader calls a route that asked is one that asked. A page with [`revalidate`](pages-and-routing.md) that asks is rendered for each visitor and not kept (`X-Borgo-Cache: bypass`), and `borgo export` fails on it by name. It fails on a page whose loader calls a route that asks as well, in Go or in TypeScript, and the log names the route.

Headers leave before the last part of a stream runs, and cannot be taken back:

- A page with `hydrate = false` that streams, and a `Response` of your own with a body that streams (a CSV from a loader), are `private, no-store` in an app that decides, asked or not. A page that hydrates is not: nothing in it can ask by then.
- Anywhere else, once an answer has left with headers that let a cache keep it, every question is a no and the log names the route. In a Go handler, ask before the first flush.

## Testing who may do what

`loaderContext` and `actionContext` of `borgo-framework/testing` take the answers, by action: `can: { "tasks.list": true, "tasks.delete": ["1"] }`, a list being the ids it is a yes for. A question the test gave no answer for fails it with the action's name ([testing](testing.md#typescript-borgo-frameworktesting)). The decision itself is Go's, and is tested there:

```go no-check
func TestWhoDeletes(t *testing.T) {
	borgotest.Allowed(t, Me{UserID: 7}, DeleteTask, "1")
	borgotest.Denied(t, Me{UserID: 8}, DeleteTask, "1")
	borgotest.Denied(t, nil, ListTasks) // nobody signed in
}
```

A decision that ends in an error fails both, so a broken lookup does not pass for a denial.

## A guard the build did not write

`permit=` and `limit=` are mounted by `api/borgo.gen.go`, which `borgo build` and `borgo dev` write. A bare `go build` after adding one compiles the old file, and the route would be open. The binary compares the two where it starts beside its sources and refuses to boot ([BORGO_E3140](errors.md#borgo_e3140)); `borgo check` compares them in the app's folder. An image that holds the binary alone has nothing to compare: build with `borgo build`.

## What it does not do

- **Filter a list.** `tasks.list` says whether one may list; which rows come back is the query's.
- **Take an answer back.** An event stream or a websocket already open keeps the answer it was opened with. `borgo.Can` may be called in it for as long as it is open, and runs your decision each time - about the session it was opened with, whether or not it has been revoked since. `borgo.CanSubscribe` may call `borgo.Can`.
- **Guard work with no request**, such as a job, or a [`//borgo:export`](middleware-and-authorization.md#calling-go-borgoexport) function, which your own server code calls with no session.
- **Answer in a render you start yourself.** In a tree your own code gives to a stream or a prerender of `react-dom`, for an e-mail or a fragment, the imported `can()` and `usePermissions()` throw ([BORGO_E4213](errors.md#borgo_e4213)): pass the answer as a prop, or the `can` of the page.
- **Follow a hook out of its component.** `usePermissions()` called in a plain callback, which breaks the rules of hooks, may run while another visitor's component is being drawn, and reads that one. Take `can` at the top of the component.
- **Reach into a mounted package.** A package cannot name the app's actions; put `api/middleware.go` or a guard in front of what it mounts.

The reasons behind this shape are in [the design note](design/permissions.md).
