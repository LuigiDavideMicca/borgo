# Mutations from the browser

New in 2.0. `useMutation` calls an API route that changes something, shows the change at once, takes it back if the server refuses, and reads again the pages the change made old. For a form that posts and navigates, a page [`action`](pages-and-routing.md) is still the shorter way, and the one that works without JavaScript; this is for the rest: a checkbox in a list, a drag, a like.

```tsx
// pages/tasks.tsx
import { useMutation, useShown } from "borgo-framework/mutation";
import type { LoaderContext } from "borgo-framework";
import type { Task } from "@/.borgo/api-types";

export const tags = ["tasks"];

export async function loader({ api }: LoaderContext) {
  return { tasks: (await api("GET /api/tasks")).tasks ?? [] };
}

export default function Tasks(props: { tasks: Task[] }) {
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

## What is on screen

`useShown(value)` takes a value of the loader's and gives `value`, what to render, and `pending`, whether a change to it has no answer yet. What is rendered is always the same sum: **the last value the server gave, with every change still on its way applied over it, in the order they were made.** Nothing is saved and put back, so:

- two calls may be answered in any order;
- a refused call takes its own change away and leaves the others;
- an accepted change stays until the page has been read again since, and the server's value then replaces it.

Two consequences for `optimistic`:

- **It runs more than once**, over each newer value of the server's. Keep it pure, and write what is so, not what is different: set the title, take the item out by its id. A page read while a call is on its way may already hold its change, so adding an item is best made harmless twice, by a key the browser chose.
- **It is given `value`'s type and gives it back.** Derive - filter, sort, count - from `tasks.value`, after `useShown`.

Several mutations of the same data share one `useShown`: call it where the data comes in and hand the result down. One component's button and another's list then agree.

## What `useMutation` returns

| | |
| --- | --- |
| `run(options)` | Sends the call: the options [`api()`](typed-bridge.md) takes for the route, and a `signal`. It never rejects. It resolves with `{ ok: true, data }` or `{ ok: false, error, aborted }`. |
| `pending` | A call is on its way, or the page is being read again after one. |
| `error` | Why the last call that failed did, until the next `run`. The success of another call does not hide it. |
| `fields` | The fields that call was refused for, `{ title: "too short" }`: what a handler answered with [`borgo.Invalid`](typed-bridge.md). |
| `data` | What the last accepted call was answered. |
| `abort()` | Gives up the calls without an answer. |

**The same call twice is one call.** While a call is on its way, `run` with the same params, query and body returns the first one's answer: a button clicked twice. `{ repeat: true }` sends each, for a counter.

**Leaving the page does not cancel the call.** It ends where it was going, and the page the visitor went to is read again if it has to be. `abort()`, or the `signal`, cancels it; the server may have acted already, so the page is read again.

## When it fails

`error` is an `ApiError` when the server answered, with its `status`, and any other `Error` when it did not. `ApiError.is` narrows it to what the route says for one status:

```tsx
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
- **Nothing is ever sent twice** on its own.

The CSRF header and the same-origin rules are those of [`apiFetch`](security.md).

## Which pages are read again

`borgo.InvalidateTags(w, r, tags...)` does what `borgo.RevalidateTag` does for each tag - every [cached page](pages-and-routing.md#cached-pages) that lists it is dropped, here and at a CDN - and tells the browser that sent `r` which of the pages it holds list one too: the page on screen, which is then read again in place, and pages fetched ahead, which are let go. Call it once the data is stored and before writing the answer.

| The handler | The browser |
| --- | --- |
| calls `InvalidateTags` with tags | reads again the page on screen if it lists one |
| calls `InvalidateTags(w, r)` with no tag | reads nothing: nothing it shows has changed |
| does not call it | reads the page on screen again, not knowing |

A page says what it reads in its `tags` export, what its layouts' loaders read included. Since 2.0 that is read on a page that is not cached too, where it serves the browser alone.

**No tag is ever told to the browser.** It sends the route patterns of the pages it holds - `/tasks/:id`, never the address - and is answered with positions in that list. What it sends invalidates nothing: only the names the handler gives do. [The design note](design/mutations.md) has the exchange in full.

A page without client navigation - `hydrate = false`, with an island that calls `useMutation` - is reloaded when the server says it is stale, as `revalidate()` does, and otherwise left alone.

## Testing

In Go, `Invalidated` holds a handler to its tags - exactly these, in any order:

```go no-check
borgotest.Do(t, http.HandlerFunc(DeleteTask), r).Status(t, http.StatusOK).Invalidated(t, "tasks")
```

With no tag it asserts that none was invalidated. It counts `InvalidateTags`; `RevalidateTag` is not told whose request it is for, and is not counted.

## What it does not do

- It is not a cache of queries: the data is the page's, from its loader.
- It does not queue a call while the visitor is offline, nor send it later.
- It does not refresh other tabs or other visitors: [`Push`](realtime.md) an event, and call `revalidate()` on it.
- With more than one instance, `InvalidateTags` drops the copies of the process it runs in, [as `RevalidateTag` does](more-than-one-instance.md).
