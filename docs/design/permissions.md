# One permission check for every door

Before 2.0 borgo had a place to refuse at each door and nothing that made the doors agree: `borgo.Authed` and `api/middleware.go` for a route, `guard` for a page, `middleware.ts` for a path, an `if` in a loader or a server component. An app wrote "who may delete this" once per door, in two languages, and the copy it forgot was the hole. This note is the design of the one check they all ask. The guide is [permissions](../permissions.md).

## The decision is one Go function of the app's

```go
var (
	ListTasks  = borgo.NewAction("tasks.list")
	DeleteTask = borgo.NewActionOn("tasks.delete") // asked about one task
)

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error)
```

- **It is not handed the request.** It sees the session, the action and the id of the resource, so its answer cannot depend on which door asked. That is the whole guarantee, and it is why there is no `*http.Request` in the signature.
- **An action is a Go variable**, declared once. `borgogen` reads the declarations, mounts them with the function (`borgo.HandlePermissions` in `api/borgo.gen.go`), and writes the names into `interface Permissions` of `.borgo/api-types.d.ts`. A misspelt action does not compile in Go and does not type-check in TypeScript; one that needs a resource and is given none fails the type-check too.
- **Not a role model.** No table, no roles, no inheritance, no rule language: the function reads whatever the app has.

## Where each door asks

| Door | How it asks | A denial is |
| --- | --- | --- |
| API route | `//borgo:route DELETE /api/tasks/{id} permit=DeleteTask on=id`, or `borgo.Permit(DeleteTask, "id")(handler)` | 401 without a session, 403 with one, as `borgo.Authed` writes them |
| Anything in Go that has the request | `borgo.Can(r, DeleteTask, id)` | `false` |
| Page or layout | `export const guard = requires("tasks.read", ({ params }) => params.id)` | 401 or 403, before any loader, action, slot or interceptor of the route runs |
| Loader, action, server component | `await can("tasks.delete", id)` | `false` |
| The same, as an answer | `await denied("tasks.delete", id)` | the 401 or 403 to return, or `null` |

`can`, `denied` and `requires` are `borgo-framework/permissions`, an entry a browser bundle refuses ([BORGO_E4157](../errors.md#borgo_e4157)). There is no `<Permitted>` component: written in a client component it would send what it hides ([server children](../client-navigation.md#server-children-are-sent-whether-or-not-they-are-drawn)), and in a server component it is `{(await can("x")) && <X />}`.

## How a render asks

The render service has no key and no say. It posts the action and the resource to `/__borgo/permit` on Go's internal listener, behind the boot key like the exports, and hands back the session **the front itself verified and stated** on the page's request, whose client spelling the front deletes. Not the browser's cookie: an `api/middleware.go` that made this request somebody else's with `borgo.WithSession` ("view as") would be undone by asking again with the cookie.

One case has a newer truth than the front's statement: a form action or a loader whose api call wrote the session cookie (sign-in, sign-out, change of workspace) and then renders. Go is then asked with both cookies. If the session the front stated is the one the old cookie holds, the new cookie is read; if it is not, middleware put it there, and it stays.

Which request a call belongs to is followed with `AsyncLocalStorage`, so a component takes no argument. An answer is remembered for the rest of one `GET`; a request that may change something (an action) remembers nothing.

## What fails, fails closed

Denied, and logged: no decision registered, an action the app does not declare, a resource missing where one is needed or given where none is, an error, a panic, Go not answering, a call outside a request (which throws). An error answers what a denial answers: a visitor is not told that the check broke.

## Nothing asked for is kept

If a request asked, its answer is private: the render marks it, `Cache-Control` becomes `private, no-store` whatever `middleware.ts` or a handler said, the headers CDNs read are removed, the page cache refuses the copy and serves each visitor their own render, and `borgo export` refuses the page by name. An `/api` answer that asked is held to the same. In a render that would be shared, `can` answers `false` without asking.

A document that streams sends its headers before its last component has run. In an app that imports `borgo-framework/permissions` such a document is private from the start, asked or not: headers cannot be taken back.

## What it costs an app that does not use it

Nothing in the browser, no hop, no `AsyncLocalStorage`, no wrapper in Go; `borgogen` writes the same files.

## Not covered

- **Rows.** A list is one action. Filtering it to what the visitor may see is the query's job.
- **A decision already made.** A document half sent, an open event stream and a websocket keep the answer they were opened with. `borgo.CanSubscribe` may ask `borgo.Can`; nothing asks again later.
- **What a page hands to a client component.** `<Gate allowed={await can("x")}><Secret /></Gate>` sends the secret when `Gate` is a client component.
- **`//borgo:export` functions.** They are called by the app's own server code, with no session.
- **Work with no request**: a job, a cron, a command.
- **Mounted packages** cannot declare or name the app's actions. The app puts its own guard in front of what it mounts.
