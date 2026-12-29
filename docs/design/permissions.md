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

//borgo:permit-each - optional: the same for a list, in one query
func PermitEach(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) ([]bool, error)
```

- **It is not handed the request.** It sees the session, the site and the name of it the request is for ([sites](../sites.md)), the action and the id of the resource, so its answer cannot depend on which door asked. That is the whole guarantee, and it is why there is no `*http.Request` in the signature.
- **An action is a Go variable**, declared once. `borgogen` reads the declarations, mounts them with the function (`borgo.HandlePermissions` in `api/borgo.gen.go`), and writes the names into `interface Permissions` of `.borgo/api-types.d.ts`. A misspelt action does not compile in Go and does not type-check in TypeScript; one that needs a resource and is given none fails the type-check too.
- **Not a role model.** No table, no roles, no inheritance, no rule language: the function reads whatever the app has.

## Where each door asks

| Door | How it asks | A denial is |
| --- | --- | --- |
| API route | `//borgo:route DELETE /api/tasks/{id} permit=DeleteTask on=id`, or `borgo.Permit(DeleteTask, "id")(handler)` | 401 without a session, 403 with one, as `borgo.Authed` writes them |
| Anything in Go that has the request | `borgo.Can(r, DeleteTask, id)` | `false` |
| Page or layout | `export const guard = requires("tasks.read", ({ params }) => params.id)` | 401 or 403, before any loader, action, slot or interceptor of the route runs |
| Guard, loader, action, kept component, route of `api/*.ts` | `await can("tasks.delete", id)`, from what it is given | `false` |
| Server component | `const { can } = usePermissions()`, then the same | `false` |
| The same, about a list | `await canEach("tasks.delete", ids)`, `borgo.CanEach(r, DeleteTask, ids)` | `false` in its place |
| The same, as an answer | `await denied("tasks.delete", id)` | the 401 or 403 to return, or `null` |

They are handed over, made for one request ([why](given-permissions.md)). `requires`, `usePermissions`, and a `can`, `canEach` and `denied` that look the request up are `borgo-framework/permissions`, an entry a browser bundle refuses ([BORGO_E4157](../errors.md#borgo_e4157)). There is no `<Permitted>` component: written in a client component it would send what it hides ([server children](../client-navigation.md#server-children-are-sent-whether-or-not-they-are-drawn)), and in a server component it is `{(await can("x")) && <X />}`.

## How a render asks

The render service has no key and no say. While it answers a page, the front keeps that page's request in memory under a random name, and states only the name (`X-Borgo-Page`; a client's is deleted). The render posts the action, the ids and the name to `/__borgo/permit` on Go's internal listener, behind the boot key like the exports. Whose request it is never leaves Go, so nothing is compared to guess where a session came from. When the page has been answered the name is gone, and a question that brings it is denied.

**The subject is whoever this request would be, made again now.** While nothing was sent that may have changed it, that is the request as `api/middleware.go` handed it on. After that, Go takes the page's request as it was *before* the middleware, with its own method and headers, no body, and the cookies as they are now, and sends it through the app's own chain - `api/middleware.go`, then the session check - to a handler that notes who arrived. The rule it serves: **within one response nobody gains a right that neither the original request nor the same request with the current cookies has; when that cannot be told, no.**

- **Its own method and headers**, because a middleware may lower a visitor by them. The first version made it a `GET`, and whoever was lowered on a form post was not after any API call.
- **What counts as a change** is an API call that is no `GET` or `HEAD`, or that wrote a cookie, or a `//borgo:export` called in an action. The render counts one as it is sent and as it is over, since one given up on may have been carried out; Go counts what arrives, and one that names no page - the app's own `fetch` - counts for every page open. Who asks is found once for each moment, and for every question while a call is still being answered.
- **The cookies** are what RFC 6265bis has a browser send to this page's address (`cookie-jar.ts`): path, default path, domain, `Secure`, prefixes, `Max-Age` before `Expires`, a deletion only of the same name, domain and path. A browser does not say the path and domain of the cookies it sent, so a `Set-Cookie` under one of their names has more than one outcome. The render sends every one, up to eight, Go asks about each, and unless they are the same person nobody is asked about. Only `borgo_session` and `__Host-` names are known to be one cookie.
- **The middleware can tell**: `borgo.IsReplay`, from the request's context, so no header of a client's can say it. borgo's limiter does not count one.

Two other ways were weighed. Rendering the whole answer in a second pass after an action that changed the session would run every loader's side effects twice, and an action's `actionData` would have to travel between the two. Reading the new cookie directly is what the first version did: it knew nothing of what the middleware does with a session, and a session revoked without a cookie kept its answers.

**One turn, one call.** The questions asked in one turn of the render's event loop go to Go together, by action, and at most four calls of a request wait at a time; what is asked meanwhile goes in the next. In Go at most sixteen decisions of a request are being taken at once. A thousand components that each ask are one call, where they had been a thousand connections.

**The decision sees the same at every door.** Its context keeps the end and the deadline of the request and borgo's trace, and hides every other value, in an API handler too: there the middleware's values would be present, and in a page's question they could not all be. A rule that refuses by such a value refuses nobody, so reading one is logged in production as well, once for each route.

A question asked with what a guard, a loader, an action, a component or a route was given is that request's. Of the imported ones, which request a call belongs to is followed with `AsyncLocalStorage`. In an app whose Go half decides it is on from the first page, not from the first import. An answer is remembered for the rest of one `GET`, until a change.

## What fails, fails closed

Denied, and logged with the route: no decision registered, an action the app does not declare, a resource missing where one is needed or given where none is, an error, a panic, no decision within `BORGO_PERMISSION_TIMEOUT`, decisions of one request that take more than `BORGO_PERMISSION_BUDGET` together, more than `BORGO_PERMISSION_MAX` decisions in a request, a page that has ended, an answer that has left as public, Go not answering, a call outside a request (which throws). What the visitor is told depends on whether somebody said no:

- **Undecided** is a 503 with `Retry-After`, without the reason: an error, a panic, a time or a budget that is over, Go not answering, and a middleware that failed or ran out of time as it was asked who is there now. The first version answered these as a denial. That was closed as well, and it was wrong: a customer was told that he may not see what is his, and a monitor saw a 200 or a 403 while the store was down. `can` has no third answer, so it throws `PermissionUndecidedError` into the error page. When a renderer hides the error behind the fallback of a `Suspense`, the page is given up for the error page all the same, until its headers have left. After that it is a no.
- **Everything else is a denial.** What a client can cause at will must not look like a fault: cookies that leave it open who asks, and an id that is none. The ceiling of `BORGO_PERMISSION_MAX` is one too: it is reached by a page that asks once for each row, does so every time, and is repaired in the code - `Retry-After` would promise something else. An action nobody declared and an app without a decision are mistakes of the same kind.

`borgo.Can` answers `false` for both, since it is a boolean in the middle of a handler; `borgo.Decide` tells them apart with `borgo.ErrUndecided`, and `permit=` uses it.

A list whose `//borgo:permit-each` fails is asked again one by one, inside the same time and the same sixteen places, so one row that is broken is undecided alone. When the first sixteen fail too it is the store, and the rest is not asked.
 What a client or an error wrote is quoted in the log. A visitor who left is told no, and nothing is logged.

A promise is truthy, so a question nobody awaits fails open. The build reads the app's sources for it ([BORGO_E4158](../errors.md#borgo_e4158)).

A `permit=` that `api/borgo.gen.go` does not carry fails open too. The generated file says which guards it mounts, and the boot compares ([BORGO_E3140](../errors.md#borgo_e3140)).

## Nothing asked for is kept

If a request asked, its answer is private: `Cache-Control` becomes `private, no-store` whatever `middleware.ts` or a handler said, `Expires` and the headers CDNs read are removed, the page cache refuses the copy and serves each visitor their own render, and `borgo export` refuses the page by name. An `/api` answer that asked is held to the same, and when a page made the call the page is held to it as well: Go marks the page, and says so to the render with `X-Borgo-Private` for the copies that are nobody's. In a render that would be shared, `can` answers `false` without asking.

Headers cannot be taken back, so there are two rules for what streams:

- What may still ask is private from the start: a page with `hydrate = false`, whose components run as it streams, and a `Response` of the app's own.
- Go notes how every answer left. If it left as something a cache may keep - and an answer to a `GET` that says nothing may be kept - every later question is a no, and an error in the log. A page that hydrates is not made private for streaming: the import is refused in its components, so nothing in it can ask late, and this rule stands behind that one.

## What it costs an app that does not use it

Nothing in the browser, no hop, no `AsyncLocalStorage`, no wrapper in Go; `borgogen` writes the same files, but for the list of guards an app with a `limit=` has. The build looks for the import and parses only a file that has it.

## Not covered

- **A revocation nobody can see.** An action that ends a session by writing to a database from the render service, with no API call and no cookie, is no change the page knows of. The next request is asked about as it should be; the rest of this one is not, unless `api/middleware.go` does not cover the page, where a session is read again for every question of an action.
- **Work two requests share.** A promise one visitor's request started and another awaits asks about the first, while the first is open. JavaScript cannot tell who is waiting. After it has ended the answer is no.
- **`ctx.session` and `locals`** after an action are the request's, not the new session's.
- **What the build cannot follow**: `can` in an object, an array or a class, exported again, imported with `import()`, a function of another file that returns a question and is not awaited, and an answer that is read and not acted on.
- **Which cookies a browser refuses** by the public suffix list, by its limits on how many it keeps, or by a policy of its own.
- **An API call sent from a `GET`'s loader with the app's own `fetch`** is counted by Go as it arrives, but an answer remembered before it is not asked again.
- **An image without sources** cannot compare its guards at boot.
- **Rows.** A list is one action. Filtering it to what the visitor may see is the query's job.
- **A decision already made.** A document half sent, an open event stream and a websocket keep the answer they were opened with. `borgo.CanSubscribe` may ask `borgo.Can`; nothing asks again later.
- **What a page hands to a client component.** `<Gate allowed={await can("x")}><Secret /></Gate>` sends the secret when `Gate` is a client component.
- **`//borgo:export` functions.** They are called by the app's own server code, with no session.
- **Work with no request**: a job, a cron, a command.
- **Mounted packages** cannot declare or name the app's actions. The app puts its own guard in front of what it mounts.
