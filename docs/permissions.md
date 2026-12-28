# Permissions

New in 2.0. One function of your app decides who may do what, and every place that has to know asks it: an API route, a page's guard, a loader, a form action, a server component. The decision is taken in Go, for the session of the request, and never in the browser.

borgo brings the question and the doors. It has no roles, no tables and no rule language: your function reads whatever your app has.

## The decision

```go no-check
package api

import (
	"context"

	"github.com/LuigiDavideMicca/borgo"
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
- `who.Site()` and `who.Host()` say which [site](sites.md) the request is for and under which of its names, as the Go front decided from `sites.ts`. Both are `""` in an app without `sites.ts`: there nothing says which names are the app's, and borgo does not repeat one only the client wrote.
- The function is **not given the request**, and `ctx` holds **none of the values** `api/middleware.go` put on it, at any door: a page's question and an API route's have been through different code, and a decision that read one would answer them differently. What it needs is in the session, or it loads it. Under `borgo dev` the log says when a decision reads a value that was kept from it.
- `ctx` ends when the visitor leaves, and after `BORGO_PERMISSION_TIMEOUT` (`5s`). Hand it to the queries.
- Anything that is not a clean yes is a no: an error (whatever the boolean beside it says), a panic, no answer in time, an action nobody declared, a resource missing where one is needed. Each of these is logged as `permission … was denied, not decided`, with the route; the visitor sees the same refusal. `borgo dev` also shows it as an error of the page.

## At each door

| Where | Write | Refused |
| --- | --- | --- |
| An API route | `//borgo:route DELETE /api/tasks/{id} permit=DeleteTask on=id` | 401 with no session, 403 with one; the handler does not run |
| Inside a handler | `borgo.Can(r, DeleteTask, id)` | `false` |
| A page, or every page under a layout | `export const guard = requires("tasks.list")` | 401 or 403; no loader, action or slot runs |
| A loader, an action, a server component | `await can("tasks.delete", id)` | `false` |
| The same, about a list | `await canEach("tasks.delete", ids)`, or `borgo.CanEach(r, DeleteTask, ids)` in Go | `false` in its place |
| A loader or an action, as an answer | `await denied("tasks.delete", id)` | the 401 or 403 to return; `null` when allowed |

```tsx no-check
import { canEach, denied, requires } from "borgo-framework/permissions";

export const guard = requires("tasks.list");
// about one thing: the id comes from the address
// export const guard = requires("tasks.delete", ({ params }) => params.id);

export async function loader({ api }: LoaderContext) {
  const { tasks } = await api("GET /api/tasks");
  // one question for the list: what the page may show, decided on the server
  const may = await canEach("tasks.delete", tasks.map((t) => t.id));
  return { tasks: tasks.map((t, i) => ({ ...t, mayDelete: may[i] })) };
}

export async function action({ request, api }: ActionContext) {
  const id = String((await request.formData()).get("id"));
  const no = await denied("tasks.delete", id);
  if (no) return no;
  await api("DELETE /api/tasks/{id}", { params: { id } });
  return { deleted: id };
}
```

In a [server component](client-navigation.md#server-pages-borgo_engine2) there is nothing to pass: `{(await can("tasks.delete", id)) && <DeleteButton id={id} />}`.

The names are typed. `can("tasks.delte", id)` and `can("tasks.delete")` without its id fail `tsc`, from the `Permissions` interface borgogen writes in `.borgo/api-types.d.ts`.

### A question has to be awaited

`can` answers a promise, and a promise is truthy: `if (!can("x")) return no` lets everybody in, and `rows.filter((r) => can("x", r.id))` keeps every row. TypeScript accepts both. `borgo build`, `borgo dev` and `borgo check` refuse them with [BORGO_E4158](errors.md#borgo_e4158): a question is awaited, returned, or one of a list handed to `Promise.all`, and it is asked inside a function, never as a module loads. The import is followed under any name. What is not seen: `can` assigned to a variable or handed on, or exported again from a module of yours, and a caller that forgets to await **your** function that returns a question.

### A list in one query

`canEach` and `borgo.CanEach` are one call, and by default one run of your function for each id. When that is one query too many, write the same decision for many beside the first:

```go no-check
//borgo:permit-each
func PermitEach(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) ([]bool, error) {
	// one answer for each resource, in their order; an error, or another number of answers, denies them all
}
```

It is asked for two ids or more. `borgotest.Allowed` and `Denied` ask both and fail when they differ. One request may ask for a thousand decisions, a page's and its API calls' together (`BORGO_PERMISSION_MAX`, `0` for no ceiling), and past that every answer is a no; a list under `//borgo:permit-each` counts as one.

**Hiding a button is not a check.** A visitor can call `DELETE /api/tasks/7` without your page. Put `permit=` on the route; the `can()` in the page is for what the page shows.

### Sending a visitor to sign in

`requires` answers 401. To redirect instead, write the guard with `denied`:

```tsx no-check
export const guard: Guard = async ({ url }) => {
  const no = await denied("tasks.list");
  if (no?.status === 401) return redirect(`/login?next=${encodeURIComponent(url.pathname)}`);
  return no ?? undefined;
};
```

### In the browser

`borgo-framework/permissions` in anything that is bundled for a browser fails the build with [BORGO_E4157](errors.md#borgo_e4157), naming the file. A client component is given the answer as a prop. Do not give it the protected content as well: what stands between the tags of a client component is sent whether or not it is drawn, so `<Gate open={await can("x")}><Secret /></Gate>` sends the secret. Write `{(await can("x")) && <Secret />}` in the server component.

## Which session is asked about

The one the Go front verified on this request: signature, expiry and [`CheckSession`](auth-and-sessions.md#revoking-sessions). A session that `api/middleware.go` put there with `borgo.WithSession` counts, so "view as" holds in the pages too. No header or field a browser sends is read.

**After a change, it is whoever a new request would be.** Once an API call of the page may have changed who asks - it was no `GET`, or it wrote a cookie - the questions that follow are about whoever would open this address now, with the cookies as they are now. Your `CheckSession` and your `api/middleware.go` say who that is: the middleware runs again for it, once for each such call, on a `GET` of the page whose answer nobody sees. So a middleware that counts or writes does it once more. When it answers by itself instead of handing the request on, nobody is asked about and the answer is no, logged. `ctx.session` and `locals` of a loader are not read again: they are what the request came with.

An answer is remembered for the rest of one `GET`, until such a change, so asking the same thing in five components is one call. Nothing is remembered between requests.

**Ask inside the request.** A question asked after its page was answered - from a timer, or work started and not awaited - is a no, logged. Work that several requests share (a cached promise, a batching loader) must not ask while it runs: it belongs to the request that started it, and as long as that one is open the answer is about its visitor. Ask first, and share what does not depend on who asks.

## Caches

A page or an `/api` answer that asked is its visitor's alone. `Cache-Control` becomes `private, no-store`, over whatever a handler or `middleware.ts` set, and `Expires` and the headers CDNs read are removed (every `…-Cache-Control`, `Surrogate-Control`, cache tags). A page whose loader calls a route that asked is one that asked. A page with [`revalidate`](pages-and-routing.md) that asks is rendered for each visitor and not kept (`X-Borgo-Cache: bypass`), and `borgo export` fails on it by name.

Headers leave before the last part of a stream runs, and cannot be taken back:

- A page with `hydrate = false` that streams, and a `Response` of your own with a body that streams (a CSV from a loader), are `private, no-store` in an app that decides, asked or not. A page that hydrates is not: nothing in it can ask by then.
- Anywhere else, once an answer has left with headers that let a cache keep it, every question is a no and the log names the route. In a Go handler, ask before the first flush.

## Testing who may do what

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
- **Take an answer back.** An event stream or a websocket already open keeps the answer it was opened with. `borgo.CanSubscribe` may call `borgo.Can`.
- **Guard work with no request**, such as a job, or a [`//borgo:export`](middleware-and-authorization.md#calling-go-borgoexport) function, which your own server code calls with no session.
- **Reach into a mounted package.** A package cannot name the app's actions; put `api/middleware.go` or a guard in front of what it mounts.

The reasons behind this shape are in [the design note](design/permissions.md).
