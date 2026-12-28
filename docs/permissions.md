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
- The function is **not given the request**, so its answer cannot depend on which door asked.
- Anything that is not a clean yes is a no: an error (whatever the boolean beside it says), a panic, an action nobody declared, a resource missing where one is needed. Each of these is logged as `permission … was denied, not decided`; the visitor sees the same refusal.

## At each door

| Where | Write | Refused |
| --- | --- | --- |
| An API route | `//borgo:route DELETE /api/tasks/{id} permit=DeleteTask on=id` | 401 with no session, 403 with one; the handler does not run |
| Inside a handler | `borgo.Can(r, DeleteTask, id)` | `false` |
| A page, or every page under a layout | `export const guard = requires("tasks.list")` | 401 or 403; no loader, action or slot runs |
| A loader, an action, a server component | `await can("tasks.delete", id)` | `false` |
| A loader or an action, as an answer | `await denied("tasks.delete", id)` | the 401 or 403 to return; `null` when allowed |

```tsx no-check
import { can, denied, requires } from "borgo-framework/permissions";

export const guard = requires("tasks.list");
// about one thing: the id comes from the address
// export const guard = requires("tasks.delete", ({ params }) => params.id);

export async function loader({ api }: LoaderContext) {
  const { tasks } = await api("GET /api/tasks");
  // one question per task: what the page may show, decided on the server
  return { tasks: await Promise.all(tasks.map(async (t) => ({ ...t, mayDelete: await can("tasks.delete", t.id) }))) };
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

The one the Go front verified on this request: signature, expiry and [`CheckSession`](auth-and-sessions.md#revoking-sessions). A session that `api/middleware.go` put there with `borgo.WithSession` counts, so "view as" holds in the pages too. After an action's api call signs somebody in or out, the page rendered in the same request is asked about as the new session. No header or field a browser sends is read.

An answer is remembered for the rest of one `GET`, so asking the same thing in five components is one call. Nothing is remembered between requests.

## Caches

A page or an `/api` answer that asked is its visitor's alone. `Cache-Control` becomes `private, no-store`, over whatever a handler or `middleware.ts` set, and the headers CDNs read are removed. A page with [`revalidate`](pages-and-routing.md) that asks is rendered for each visitor and not kept (`X-Borgo-Cache: bypass`), and `borgo export` fails on it by name.

In an app that imports `borgo-framework/permissions`, every document that streams is `private, no-store`: its headers leave before its last component could ask.

## Testing who may do what

```go no-check
func TestWhoDeletes(t *testing.T) {
	borgotest.Allowed(t, Me{UserID: 7}, DeleteTask, "1")
	borgotest.Denied(t, Me{UserID: 8}, DeleteTask, "1")
	borgotest.Denied(t, nil, ListTasks) // nobody signed in
}
```

A decision that ends in an error fails both, so a broken lookup does not pass for a denial.

## What it does not do

- **Filter a list.** `tasks.list` says whether one may list; which rows come back is the query's.
- **Take an answer back.** An event stream or a websocket already open keeps the answer it was opened with. `borgo.CanSubscribe` may call `borgo.Can`.
- **Guard work with no request**, such as a job, or a [`//borgo:export`](middleware-and-authorization.md#calling-go-borgoexport) function, which your own server code calls with no session.
- **Reach into a mounted package.** A package cannot name the app's actions; put `api/middleware.go` or a guard in front of what it mounts.

The reasons behind this shape are in [the design note](design/permissions.md).
