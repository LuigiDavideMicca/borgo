# Mutations from the browser

New in 2.0. `useMutation` calls an API route that changes something, shows the change at once, takes it back if the server refuses, and reads again the pages the change made old. For a form that posts and navigates, a page [`action`](pages-and-routing.md) is still the shorter way, and the one that works without JavaScript; this is for the rest: a checkbox in a list, a drag, a like.

It is called in the browser, so in a `"use client"` component. The page reads the list and hands it over:

```tsx
// components/task-list.tsx
"use client";

import { useMutation, useShown } from "borgo-framework/mutation";
import type { Task } from "@/.borgo/api-types";

export function TaskList(props: { tasks: Task[] }) {
  const tasks = useShown(props.tasks);
  const remove = useMutation("DELETE /api/tasks/{id}", {
    on: tasks,
    optimistic: (now, { params }) => now.filter((task) => String(task.ID) !== params.id),
  });
  return (
    <ul>
      {tasks.value.map((task) => (
        <li key={task.ID}>
          {task.title} <button onClick={() => remove.run({ params: { id: String(task.ID) } })}>Delete</button>
        </li>
      ))}
      {remove.error && <li role="alert">It could not be deleted.</li>}
    </ul>
  );
}
```

```tsx no-check
// pages/tasks.tsx
import { useApi } from "borgo-framework";
import { TaskList } from "@/components/task-list";

export const hydrate = false;
export const tags = ["tasks"]; // what the page reads

async function Tasks() {
  const api = useApi();
  const { tasks } = await api("GET /api/tasks");
  return <TaskList tasks={tasks ?? []} />;
}

export default () => (
  <main>
    <h1>Tasks</h1>
    <Tasks />
  </main>
);
```

```go no-check
//borgo:route DELETE /api/tasks/{id}
func DeleteTask(w http.ResponseWriter, r *http.Request) {
	// ... delete it, then:
	if err := borgo.InvalidateTags(w, r, "tasks"); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	borgo.JSON(w, http.StatusOK, Deleted{Deleted: true})
}
```

The route, its params, body, answer and refusals are typed from the Go, as [`api()`](typed-bridge.md)'s are. The import is an entry of its own: an app that does not use it downloads nothing of it.

**Turn on `"navigation": true`** beside the engine [in `package.json`](intarsio.md#turn-it-on) in an app that uses it. The page is then read again where it stands. Without it a server page can only be [loaded again](#a-page-that-has-to-be-loaded): the change still shows at once, and the new page comes when nothing is typed in the old one.

On [a page that hydrates whole](pages-and-routing.md#the-page-that-hydrates-whole) the same two hooks go in the page itself, with the list from its `loader`, and the page is read again where it stands without the switch.

## What is on screen

`useShown(value)` takes a value the server gave - a prop - and gives `value`, what to render, and `pending`, whether a change to it has no answer yet. What is rendered is always the same sum: **the last value the server gave, with every change still on its way applied over it, in the order they were made.** Nothing is saved and put back, so:

- two calls may be answered in any order;
- a refused call takes its own change away and leaves the others;
- an accepted change stays until the page has been read again since, and the server's value then replaces it.

A change belongs to the page it was made on: its address, params and query included. On the next record - `/notes/2` after `/notes/1`, where React keeps the component - it is not shown, and neither are the `error`, `data` and `pending` of its call; no `key` is needed. The same holds for a layout's data. Two things start a page over at the same address: a form answered with a redirect, as a sign-out is, and [`resubscribe()`](realtime.md#who-is-sent-what), which an app calls where its reader changes without a reload. The changes and the calls of the reader before are not shown to the next, nor joined.

Two consequences for `optimistic`:

- **It runs more than once**, over each newer value of the server's. Keep it pure, and write what is so, not what is different: set the title, take the item out by its id. A page read while a call is on its way may already hold its change, so adding an item is best made harmless twice, by a key the browser chose. `now + 1` is not harmless: a page read between the server's write and its answer shows the number one too high until the page is read for the answer. **With [`Push`](realtime.md) that is the ordinary case, not a rare one**: the event of a write reaches the page before the write's own answer, so a page that calls `revalidate()` on it counts nearly every change of its own twice for a moment. There, send and set the value itself - `liked: true`, the new total - or leave `optimistic` out.
- **One that throws shows nothing.** The call is sent all the same, and the error is reported once, to the console and to [`onClientError`](api-reference.md).
- **It is given `value`'s type and gives it back.** Derive - filter, sort, count - from `tasks.value`, after `useShown`.

Several mutations of the same data share one `useShown`: call it where the data comes in and hand the result down. One component's button and another's list then agree.

## What `useMutation` returns

| Field | What it is |
| --- | --- |
| `run(options)` | Sends the call: the options [`api()`](typed-bridge.md) takes for the route, and a `signal`. It never rejects. It resolves with `{ ok: true, data }` or `{ ok: false, error, aborted }`. |
| `pending` | A call is on its way, or the page is being read again after one. |
| `error` | Why the last call that failed did, until the next `run`. The success of another call does not hide it. |
| `fields` | The fields that call was refused for, `{ title: "too short" }`: what a handler answered with [`borgo.Invalid`](typed-bridge.md). |
| `data` | What the last accepted call was answered. |
| `abort()` | Gives up this hook's calls without an answer. |

**The same call twice is one call.** `run` with the same params, query, body and headers as the last call sent, still on its way, joins it and is told its answer: a button clicked twice. Only the last the page sent, by any hook: on, off, on is three calls. A call with a file, a form or anything else that cannot be compared by its value is always sent. `{ repeat: true }` sends each, for a counter - where `optimistic` is `now + 1`, and may be [one too high for a moment](#what-is-on-screen).

`abort()` and a `signal` give up for the one who asked: a call that somebody else joined goes on for them.

**Leaving the page does not cancel the call.** It ends where it was going, and the page the visitor went to is read again if it has to be. `abort()`, or the `signal`, cancels it; the server may have acted already, so the page is read again.

## When it fails

`error` is an `ApiError` when the server answered, with its `status`, and any other `Error` when it did not. `ApiError.is` narrows it to what the route says for one status:

```tsx
"use client";
import { ApiError } from "borgo-framework";
import { useMutation } from "borgo-framework/mutation";

export function Add() {
  const add = useMutation("POST /api/tasks");
  const submit = async (title: string) => {
    const said = await add.run({ body: { title, body: "" } });
    if (!said.ok && ApiError.is(said.error, "POST /api/tasks", 400)) console.warn(said.error.json()?.error);
  };
  return <button onClick={() => submit("write")}>{add.pending ? "Saving..." : "Add"}</button>;
}
```

- **A `4xx`** - 401, 403, 409, 422 - was refused: the change is taken back. On a 409 the page may want the newer data: call `revalidate()`.
- **No answer, or a `5xx`,** says nothing of whether it was stored: the change is taken back and the page is read, which shows what is so.
- **The page cannot be read again**: it stays as it is, with what is typed in it, and `error` is the call's. This reading was nobody's click, so nothing it is answered with leaves the page - not a failure, nor a redirect to the sign-in, nor a 404 because the record is gone. It is given 15 seconds, and is read again at the next answer. After a call that deletes what the page is about, go elsewhere yourself: `if (said.ok) navigate("/notes")`.
- **The app was deployed since the page was opened**: its data is not for the page this tab has, so the page is loaded, as a link would do - once no call is on its way and [nothing is typed in it](#a-page-that-has-to-be-loaded).
- **Nothing is ever sent twice** on its own.

The CSRF header and the same-origin rules are those of [`apiFetch`](security.md).

## Which pages are read again

`borgo.InvalidateTags(w, r, tags...)` does what `borgo.RevalidateTag` does for each tag - every [cached page](pages-and-routing.md#cached-pages) that lists it is dropped, here and at a CDN - and tells the browser that sent `r` which of the pages it holds list one too: the page on screen, and the one under it when it is [shown in a modal](pages-and-routing.md), which are then read again in place, and pages fetched ahead, which are let go. Call it once the data is stored and before writing the answer.

| The handler | The browser |
| --- | --- |
| calls `InvalidateTags` with tags | reads again the page on screen if it lists one, or shows a change of this call |
| calls `InvalidateTags(w, r)` with no tag | reads nothing: nothing it shows has changed |
| does not call it | reads the page on screen again, not knowing |

Several answers are not several readings: the first is followed by one at once, and those that come while other calls are out share the next.

A page says what it reads in its `tags` export, what its components and its layouts read included. Since 2.0 that is read on a page that is not cached too, where it serves the browser alone. A page that shows a change and lists none of the tags has forgotten one: it is read again all the same, and `borgo dev` says so once in the browser's console.

**No tag is ever told to the browser.** The build takes `tags` out of what the browser is sent, with `revalidate`, `languages`, `cacheQuery` and `messages`, unless the page itself renders the value or [another file imports it](upgrading.md); it names each page whose `tags` it had to leave. The hook sends the route patterns of the pages it holds - `/tasks/:id`, never the address - and is answered with positions in that list. What it sends invalidates nothing: only the names the handler gives do. [The design note](design/mutations.md) has the exchange in full.

### A page that has to be loaded

A server page of an app without [`"navigation": true`](client-navigation.md#going-between-server-pages-without-a-document) cannot be read again in place: it is reloaded when the server says it is stale, and otherwise left alone. The reload waits until no call of the page is on its way - one that has hung for a minute is not waited for - and **until nothing is typed in the page**: no field has the focus or differs from what it came with. Until then the change stays on screen, with `on`, and the rest of the page is as it was. For a page where people write beside a list they change, turn navigation on, which reads the page again where it stands. The page a visitor landed on [waits in the same way the first time](client-navigation.md#going-between-server-pages-without-a-document).

## Testing

In Go, `Invalidated` holds a handler to its tags - exactly these, in any order:

```go no-check
borgotest.Do(t, http.HandlerFunc(DeleteTask), r).Status(t, http.StatusOK).Invalidated(t, "tasks")
```

With no tag it asserts that none was invalidated. It counts `InvalidateTags`; `RevalidateTag` is not told whose request it is for, and is not counted.

## What it does not do

- It is not a cache of queries: the data is the page's, from its components or its loader.
- It does not queue a call while the visitor is offline, nor send it later.
- It does not refresh other tabs or other visitors: [`Push`](realtime.md) an event, and call `revalidate()` on it.
- With more than one instance, `InvalidateTags` drops the copies of the process it runs in, [as `RevalidateTag` does](more-than-one-instance.md).
