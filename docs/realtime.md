# Realtime

Live updates in both directions: server-sent events for one-way feeds, WebSocket topics for anything browsers also write to, and typed event payloads generated from the Go source.

## Server-sent events

`borgo.SSE(w, r)` turns any handler into an event stream — it writes the headers and flushes them at once, so the browser's `EventSource` opens before the first event, and returns the stream, with `Send(event, data)` (data JSON-encoded), `Ping()` to keep idle proxies from closing it, and `Done()` for the end of the stream — the client disconnecting, or the server beginning to shut down:

```go no-check
//borgo:route GET /api/ticker
func Ticker(w http.ResponseWriter, r *http.Request) {
    stream, err := borgo.SSE(w, r)
    if err != nil {
        return
    }
    for {
        select {
        case tick := <-ticks:
            stream.Send("tick", tick)
        case <-stream.Done():
            return
        }
    }
}
```

`borgo.NewSSEHub()` adds broadcast — `hub.Publish(event, data)` from anywhere, `hub.ServeHTTP` as the route handler:

```go
var events = borgo.NewSSEHub()

//borgo:route GET /api/events
func Events(w http.ResponseWriter, r *http.Request) {
	events.ServeHTTP(w, r)
}

//borgo:route POST /api/tasks
func CreateTask(w http.ResponseWriter, r *http.Request) {
	body, err := borgo.Bind[TaskCreate](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	task := Task{Title: body.Title}
	events.Publish("task-created", task)
	borgo.JSON(w, http.StatusCreated, TaskItem{Task: task})
}
```

An event stream is an ordinary `/api` route: everyone who can open it gets every event published on its hub, logged in or not. Wrap it in `borgo.Authed`, or cover it in [`api/middleware.go`](middleware-and-authorization.md), when the events are not public.

And in the page, a client component that starts from what the server drew:

```tsx
// components/live-tasks.tsx
"use client";
import { useEffect, useState } from "react";
import { api } from "borgo-framework";
import type { Task } from "@/.borgo/api-types";

export function LiveTasks({ first }: { first: Task[] }) {
  const [tasks, setTasks] = useState(first);
  useEffect(() => {
    const source = new EventSource("/api/events");
    const refresh = async () => setTasks((await api("GET /api/tasks")).tasks ?? []);
    source.addEventListener("task-created", refresh);
    return () => source.close();
  }, []);
  return (
    <ul>
      {tasks.map((t) => (
        <li key={t.ID}>{t.title}</li>
      ))}
    </ul>
  );
}
```

```tsx no-check
// pages/tasks.tsx, a server page
import { useApi } from "borgo-framework";
import { LiveTasks } from "@/components/live-tasks";

export const hydrate = false;

async function Tasks() {
  const api = useApi();
  const { tasks } = await api("GET /api/tasks");
  return <LiveTasks first={tasks ?? []} />;
}

export default () => <Tasks />;
```

`Send` and `Ping` return an error, and it is worth reading: a stream the handler ended itself with `stream.Close()` answers every later write with `borgo.ErrStreamClosed` (one value, `errors.Is`-able), while a stream the client dropped or the server is shutting down reports whatever the connection reported — that is the more useful answer, and `Done()` is where you watch for it. `Close()` is for the handler that detached the request context (`context.WithoutCancel`, a clone onto a background context) and so holds a stream no disconnection will ever end: idempotent, safe from any goroutine, and it writes nothing — the response ends when the handler returns. The hub has the same pair: `hub.Subscribers()` for the live count (publish it on a timer for presence, or skip producing when it is zero) and `hub.Close()`, which ends every open stream and makes later `Publish` calls no-ops.

Create a task in one tab, watch it appear in the other. The stream is written by the process that answers the port, nothing between it and the socket buffers, so a plain `EventSource` works with no client library, and the whole thing is standard library on the Go side.

A publish never blocks on a slow subscriber — a subscriber whose buffer is full misses that frame rather than stalling everyone else, which is one more reason to refetch state rather than apply deltas — and a subscriber that disappears without closing its connection — a laptop lid, a dropped mobile connection — is reaped rather than holding a goroutine and a file descriptor forever: every write carries a 10-second deadline, so a stream nobody is reading errors out on its next frame and unsubscribes itself.

## WebSocket topics

> **A topic is what your app says it is.** Every topic a socket asks for is
> put to `borgo.CanSubscribe` at the handshake, with the session already
> verified, before the socket is upgraded — see [who may hold a topic](#who-may-hold-a-topic).
> Without a check, `borgo dev` leaves every topic open and says so at
> startup; `borgo start` refuses every subscription, and says so too.
> Through 0.22 nothing was asked: an anonymous client with no cookie read a
> private channel by guessing its name, and `__count` told it how many
> people were in the room. That is the hole the check closes.
>
> **And a payload is not proof it came from Go.** Without `borgo.CanPublish`,
> every socket a topic admits may publish any event on it - the ones `Push`
> sends included, with any data. See [who may hold a topic](#who-may-hold-a-topic).

The Go process that answers the public port is also the WebSocket server: `/ws` is answered in-process, behind `api/middleware.go` and the same session verification as every page, by a relay written on `net/http` alone. Browsers join named topics with the `subscribe` helper; every `{event, data}` published on a topic reaches every subscriber, including the publisher's other tabs:

```tsx
import { subscribe } from "borgo-framework";

const channel = subscribe("live", (event, data) => { /* ... */ });
channel.publish("message", "hello");   // browser -> everyone on the topic
channel.close();
```

`subscribe` returns the channel, not a cleanup function, so `useEffect(() => subscribe(...))` is a type error - deliberately: the socket has to be closed when the component goes, or every navigation leaves one open. In a component, open it in the effect and close it in the effect's cleanup:

```tsx
"use client";
import { useEffect, useState } from "react";
import { subscribe } from "borgo-framework";

export function Presence({ topic }: { topic: string }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const channel = subscribe(topic, (event, data) => {
      if (event === "__count") setCount(data as number);
    });
    return () => channel.close();
  }, [topic]);
  return <p>{count} here</p>;
}
```

The built-in `__count` event reports the topic's subscriber count (presence for free), and the connection reconnects itself. When presence needs names and not a number, `borgo.Subscribers[Me](topic)` is the Go side of the same fact — the session of every socket holding the topic, one entry per socket — and the count event, which reaches every subscriber on each join and leave, is the moment for a page to ask a route of yours for them again. One close is final: a socket the server refuses — the handshake's `Origin` is not the server's own, or there is no `Origin` and `BORGO_WS_ALLOW_NO_ORIGIN` is unset, or a topic `CanSubscribe` said no to — is closed with code `4403` and a reason naming the origin, or the switch, or the topic; `subscribe` stops redialling, and reports the reason to an `onRefused` callback — `subscribe(topic, handler, { onRefused })` — or to `console.error` without one. Every other close keeps reconnecting with backoff.

On the Go side, `borgo.Push(topic, event, data)` publishes into the same topics. Since 0.30 that is a call inside the process, not a request: there is no endpoint, no key, and nothing crosses the network. It returns an error for an event no subscriber could ever receive — a topic no handshake could name (empty, blank, over 128 characters, containing a comma), or a payload over the 1 MB a socket may carry — and `nil` for a topic nobody holds right now, which is delivered to nobody. An app that mounts borgo's handlers on a server of its own mounts `borgo.Realtime()` at `/ws` — one relay per process, configured from the environment, its `101` carrying the security headers — and `Push` reaches it the same way.

```go
borgo.Push("live", "task-created", task.Title)
```

### Who may hold a topic

`borgo.CanSubscribe` registers the check every topic a socket asks for must pass. It runs once per topic at the handshake, before the socket is upgraded, with the request the socket came in on — so it reads the session with `GetSession` as a handler would, the front having verified it, and a `CheckSession` you registered is consulted once for the whole handshake. A refused topic closes the socket with `4403` and a reason naming the topic; `__count` is a subscription like any other, so a refused topic's count is never seen either.

```go
type User struct{ ID, Name string }

func init() {
	borgo.CanSubscribe(func(r *http.Request, topic string) bool {
		if topic == "lobby" {
			return true
		}
		user, ok := borgo.GetSession[User](r)
		return ok && topic == "user:"+user.ID
	})
}
```

Key a per-user topic by an id the app assigns, not by a name the user chose: a topic cannot hold a `,`, is at most 128 characters and loses the whitespace around it, so a chosen name can leave its owner with a channel the relay will not open. `examples/tasks` keys `user:<id>` for this reason.

A socket is judged once, at its handshake, and keeps its topics until it ends: a session revoked or expired afterwards is refused at its next handshake, and so is a member removed from a channel. When that is too late — and for a private room it is — the handler that made the change calls `borgo.Disconnect` after storing it:

```go
func removeMember(w http.ResponseWriter, r *http.Request, removed string) {
	// ... the membership is deleted, and the transaction committed ...
	borgo.Disconnect(func(me Me, topics []string) bool { return me.Username == removed })
}
```

It closes every socket whose session the function accepts and reports how many. The session is the one the handshake read, decoded into the type you give `SetSession`; a socket with no session is never matched. The close is not a refusal: the browser's `subscribe` dials again within a second and each socket passes `CanSubscribe` again, with the session read again — so the rule still lives in one place, a socket that may keep its topic is back at once, and one that may not is refused for good. A handshake that was being checked while `Disconnect` ran is not let in on that answer either: it is closed the same way, and dials again. A `Disconnect` therefore costs every handshake in flight a second of delay and nothing more — one pass of checks per handshake, however often it is called. Called faster than a handshake takes, though, it lets nobody in until the calls stop: after a change that touches many people, call it once, with a function that accepts all of them, not once for each. Call it after the change is stored, never before: a socket that redials faster than the commit is judged by the old rows.

A check that panics refuses — failing open would hand a private topic to whoever hits the panic — and its stack is logged once per process. `borgo.CanPublish` decides a browser's publish separately, per message, for the topic it names; without one, publishing follows `CanSubscribe` — a socket may publish to what it may hold. A refused message is dropped, the socket stays open, and the refusal is logged once per socket. Go's own `Push` is never asked: it is your code publishing. And a subscriber cannot tell the two apart: a browser's publish reaches the others as the same `{event, data}` a `Push` would, so without a `CanPublish` any socket a topic admits may emit any event name declared for it, typed or not, with whatever data it likes — the type map is a compile-time promise about your code, not a wire check.

`CanPublish` answers yes or no; it cannot make a message true. A socket allowed to publish `typing` can publish it under anybody's name, and the only way round that used to be a `POST` that Go turned into a `Push`. `borgo.OnPublish` registers a stamp instead: every message a browser publishes passes through it after `CanPublish`, and what it returns is what the subscribers receive.

```go
type Typing struct {
	Username string `json:"username"`
}

func init() {
	borgo.OnPublish(func(r *http.Request, topic, event string, _ json.RawMessage) (json.RawMessage, bool) {
		me, ok := borgo.GetSession[Me](r)
		if !ok || event != "typing" {
			return nil, false
		}
		data, err := json.Marshal(Typing{Username: me.Username})
		return data, err == nil
	})
}
```

The browser's own data is handed to the stamp and relayed only if the stamp returns it; `false` drops the message and keeps the socket. A stamp is a list of what browsers may say: the one above lets `typing` through with the server's word on who sent it, and nothing else. What it returns must be JSON a message can carry — anything else is dropped and logged once per socket, as is a stamp that panics, since a message nobody vouched for should reach nobody. `Push` is never stamped.

Without a `CanSubscribe`, `borgo dev` leaves every topic open to every socket and prints so at startup; `borgo start` refuses every subscription with `4403` and prints so too. A production relay with no rule is a relay with the wrong rule, and the one that fails loud is the one you notice before a visitor does.

## Typed events

`borgo.Push` makes the payload visible to static analysis: called with literal topic and event strings, borgogen records the payload type in a generated `"topic/event"` map, exactly like `borgo.JSON[T]` types a route. The `subscribe` callback for that topic then narrows — checking `event` types `data`, and an event name nobody declared fails `tsc`. `channel.publish` is held to the same map: on a topic with declared events, only a declared event name with its payload type compiles (CI proves both directions with deliberate wrong-payload files). Browser-published events join the map through declaration merging in any `.d.ts` of the app (see `ws-events.d.ts` in the tasks example):

```ts
declare module "borgo-framework" {
  interface WsEvents {
    "live/message": string; // browsers publish this one
  }
}
```

Topics with no declared events keep the untyped `(event: string, data: unknown)` callback.

### Computed topics: //borgo:topic

Every realtime app has per-entity topics — `"channel:"+id`, `"user:"+id` — and a computed name has no literal for borgogen to read. Name its shape on the call instead, and the generator keys the map by the pattern and keeps owning the payload type:

```go no-check
//borgo:topic channel:{id}
borgo.Push("channel:"+id, "message", msg)
```

The directive sits on the line above the call, or at the end of the line the call starts on, and names that one call; literal text and `{name}` placeholders, no `/`, no `,`, no whitespace, at most 128 characters of literal text (counted as the relay counts, in UTF-16 units). It becomes a template-literal key, `` `channel:${string}/message` ``, and `subscribe("channel:42", ...)` or ``subscribe(`channel:${id}`, ...)`` narrows `data` exactly as a literal topic does; `channel.publish` is held to it too. A pattern with no placeholder says the topic is exactly that name. Every mistake fails the run and names the line: a directive on a `Push` whose topic is already a literal, one on no `Push` at all, one claimed by two calls, one with a computed event name, a comment that looks like the directive but is not one, a malformed pattern — and a collision, where a literal `Push` names a topic the pattern admits with a payload the pattern does not carry, or two patterns nest with different payloads, since the generated file would then type one event two ways, and `tsc` settles it in silence with no Go line to point at: the literal topic keeps its own payload whatever the pattern says, and two nested patterns type the event `never`, which no handler can read. A typing that silently did not happen is the drift this exists to end. `Push` still accepts a computed topic with no directive — nothing is recorded, the subscriber keeps the untyped callback, and borgogen says nothing about it. Do not hand-write a key for the same pattern in the app's `.d.ts`: that is the same duplicate index signature, and under `skipLibCheck` nothing reports it. The escape hatch is for browser-published events, which have no Go source to read. One consequence on the client: `subscribe(topic)` with a `topic` that is any `string` is untyped, since there is no name to narrow on — it used to see every event of every literal topic at once.

One naming rule: a topic cannot contain `/`, which would make the `"topic/event"` key ambiguous and subscribe the browser to the part before the slash. Such a push still delivers — refusing to generate would break a working app over a typing detail — so borgogen warns, names the file and line, and leaves that event untyped.

### Typing nuances

`Channel.publish` is declared with method syntax on purpose: TypeScript checks method parameters bivariantly, so a typed `Channel<"live">` stays assignable to a plain `Channel` — you can keep a `Channel[]` of mixed topics for cleanup, or pass a typed channel to a helper that only ever calls `close()`. Strict property syntax would reject those assignments; the loosened direction (publishing through the widened reference) is the same escape hatch `borgo.Push` already provides, so nothing new leaks. Wrong payloads through the *typed* reference still fail `tsc`, and CI proves it with deliberate wrong-payload files.

Go stays stdlib-only: the WebSocket server is borgo's own, an RFC 6455 implementation on `net/http` in the process that answers the port. Choose SSE for one-way server→browser feeds; choose WebSocket topics for anything browsers also write to. The `/live` page in `examples/tasks` demos both directions: two-tab chat plus Go pushes, with `api/realtime.go` deciding who may hold the topic.

The relay itself stays dumb by design: it forwards `{event, data}` between subscribers and `Push`. Per-message business logic belongs in Go routes, and in `CanPublish` when the logic is a yes or a no.

## A busy topic

New in 1.6. An event is encoded once and written to every socket that holds its topic: with two thousand people in one room, each line said there is two thousand system calls, and at a few dozen lines a second that is most of what the server does. Three functions are for that room; an app that calls none of them sees no difference.

**`borgo.Coalesce`** lets the events of a busy topic go out together. One function, registered in `init()`, says how long an event may wait for others:

```go
func init() {
	borgo.Coalesce(func(topic, event string) time.Duration {
		if event == "message" && strings.HasPrefix(topic, "room:") {
			return 100 * time.Millisecond
		}
		return 0
	})
}
```

The first event of a quiet topic goes out at once, so a room where somebody speaks now and then feels no delay. What follows within the window goes out at its end, in one write for each socket. An event with no window sends what waits first, so an edit never arrives before the message it edits. The page has nothing to do: its callback is called once for each event, in order. A shared subscription ([below](#one-socket-for-a-page)) gets them in one WebSocket frame, and its calls come in one task, which React renders once; any other, a tab still running the bundle of an earlier release included, gets the frames it always did.

What waits goes to the sockets that hold the topic when it is sent: one that `Disconnect` took away hears nothing of it, and one that joined within the window may hear an event said just before, which the state it fetched may already hold. A restart loses what waits, as it loses what is queued.

**`borgo.PushEach(topics, event, data)`** tells many topics one thing, encoding it once - "something was said" to each member of a room, on a topic of their own. A topic nobody holds costs a map lookup. Its events are typed as those of `Push`: a topic written as a constant in the list is a key of its own, and a list built elsewhere takes the `//borgo:topic` of the shape its topics share.

**`borgo.SubscriberCount(topic)`** is `__count` for the server to read, when the work behind an event is worth skipping if nobody is there. It is the count of this process: behind several instances, zero does not mean that nobody is listening.

## A topic that can be resumed

A subscriber that was offline missed what happened, and through 1.x the only answer was to ask for the state again at every reconnect. Since 2.0 a topic can keep the last of its events, numbered, so that a subscriber that comes back says the last number it read and is sent what it missed - whole, in order, before anything new - or is told plainly that it cannot be, and asks for the state as before.

In Go, one declaration; `Push` is unchanged:

```go no-check
func init() {
	// the last 256 events of each room, for ten minutes
	borgo.Keep("room:*", borgo.KeepOptions{Events: 256, For: 10 * time.Minute})
}
```

In the browser, one option:

```ts no-check
subscribe("room:42", (event, data) => append(data), {
  resume: true,
  onOpen({ reconnected, recovered }) {
    // recovered: every event since the last one read comes next, in order, before anything new.
    // not recovered: too long ago, the server restarted, the first open - ask for the state.
    if (reconnected && !recovered) refetch();
  },
});
```

What a subscription with `resume: true` is promised on a kept topic: **between two `onOpen`s every event arrives once, in the order `Push` was called; at each `onOpen`, `recovered` says whether that also holds across the gap.** A resume is whole or not at all: when one event of the gap is gone, none of it is replayed and `recovered` is `false`.

The order at a reconnect that recovered is: `onOpen({ reconnected: true, recovered: true })` first, then the events that were missed, in order, then the new ones. `onOpen` says that the gap is coming, not that it has come, and not how long it is. An event that is replayed reaches the handler as a live one does - `(event, data)`, with no number and no mark - so a page cannot tell the two apart, and there is no call for the moment the replay ends: what a page does for an event has to be right for both.

**How it works.** A pattern is a topic, or the start of one followed by a star (`"feed"`, `"room:*"`; `"*"` alone is refused, since it would take in the topics written for one person). Every topic the pattern names has a history of its own and a counter of its own; where two patterns name a topic, the longer decides. The envelope of a kept topic carries the number - `{"topic":"room:42","event":"message","seq":1841,"data":…}` - which is the order the relay queued the event to every socket in. A socket that asks to resume is first told where the topic stands, in an event named `__joined` that `subscribe` reads and never hands to the page: the history's *epoch* (a random name made with the history, so that a position of before a restart is never mistaken for one of after), the latest number, a token, and whether what was missed follows. When it dials again the client gives back the last number it read and the token. An event numbered at or below the last one read is dropped, and a number that skips is a gap: the subscription leaves that socket and dials with its position. `onOpen` of a subscription that resumes comes with the relay's word, not with the connection. A topic has a history from its first event, not from being asked for: a socket that asks to resume one nobody wrote to yet is answered `recovered: false` alone, and is told where the topic stands - a second `__joined`, ahead of that first event - when there is something to stand on.

`__joined` is the relay's own name, as `__count` is: `borgo.Push` of it returns an error and a browser's publish of it is dropped. The relay's word also carries `"relay":1` beside the name, outside its data, and `subscribe` believes no `__joined` without it: whatever a browser publishes is written again by the relay from its topic, event and data alone, so the mark cannot be published - which matters during an upgrade, when an instance still on 1.x relays the name like any other. A kept topic cannot be given a window by [`borgo.Coalesce`](#a-busy-topic) - events that go out together have no position each - and a `Push` of such an event returns an error that says so. Events a browser publishes to a kept topic are numbered and kept like any other.

### Who is sent what

A history holds events from before some of its readers were let in, and a position is the client's own claim. Three things stand between a claim and the history:

- **Every handshake is judged by `CanSubscribe`, a resuming one too**, with the session of that moment. The token admits nobody.
- **The token bounds how far back.** It is an HMAC, under a key the process makes when it starts and holds nowhere else, of the topic, the history's epoch, the first position this reader may resume from, an expiry a day ahead, and the session the handshake carried. A socket that stays open is given another before the one it holds ends - the relay says `__joined` again, every twelve hours, with a fresh token for the place the socket has read to - and so is a stream of a kept hub, in an `id` with no event. A resume is honoured only from a position at or after the one the token names: a member admitted a second ago who claims position 0 is sent nothing from before. A token is of no use under another session, with no session, on another topic - one of the same pattern included - or after the session cookie was written again (a sign-in, a refresh of a sliding session: one refetch).
- **A revocation ends the reader's tokens.** [`borgo.Disconnect`](#who-may-hold-a-topic) ends every token given so far to the reader of each socket it closes - the session that socket's handshake carried, or its account where [`borgo.ReaderKey`](#when-someone-loses-access) names one - on every kept topic: let back in, that reader starts from the present, and nobody else is touched, so a room where people come and go, or a site whose sign-out calls `Disconnect`, keeps resuming. A socket with no session cannot be told from another: closing one cuts the history of its topics for everybody, as does a `Disconnect` past the 65,536 readers remembered at once, each for a day (`BORGO_REALTIME_KEEP_READERS`; `borgo_ws_revocations_widened_total` counts those). A reader is one of them however many of its sockets are closed, and however often. `Disconnect` sees the sockets that are open, and ends the tokens of the sessions it finds on them.

What an app that keeps a topic calls when it revokes - always, beside `Disconnect` or in its place - is [below](#when-someone-loses-access).

An app whose `CanSubscribe` reads something else than borgo's session - a header, a token of its own - has one reader as far as a token can tell, "nobody": there, a position is bounded by when its token was given and by `Forget`, and not by who presents it. Two things follow for such an app, and for no other:

- A token that leaks - the query of `/ws` in the log of a proxy - is of use to any reader `CanSubscribe` admits to its topic: it moves that reader's bound back to the token's own. Keep the query out of that log.
- A page that changes who is signed in without a reload still holds the positions of the reader before, and would give them at the next reader's first dial. Call `resubscribe()` where the page signs in and where it signs out: every subscription of the page, on a socket of its own or on the shared one, forgets where it stood and dials again - judged with what the browser holds now, and told `onOpen({ reconnected: true, recovered: false })`. With borgo's session the relay refuses the last reader's token by itself, and the call costs one refetch and nothing else.

```ts no-check
import { resubscribe } from "borgo-framework";

await signOut();
resubscribe();
```

Whatever is wrong with a resume - a token that is not this reader's, a position too old, another epoch, a cut, something that does not read as a position at all - the answer is the same word, `recovered: false`, and nothing after it. A client is never told why; `/metrics` is.

### When someone loses access

A kept topic gives a revocation one more thing to end. `CanSubscribe` refuses the next handshake, and `Disconnect` closes the sockets that are open; what is left is the tokens - the relay's word on where a reader may resume from, held by the page on every device that person is signed in on, good for a day, with a socket open or not. Let back in within `For` with one of them, they would be replayed what was said while they were out. So **wherever the app stores that somebody may no longer read something, it ends their tokens - always, and not only when a socket may have been down.** A handler cannot know whether one was, and `Disconnect` reaches only the sockets it finds.

What a handler does, in this order:

1. **Stores the change**, where `CanSubscribe` - and the guard of a kept hub's route - reads it.
2. **Ends the tokens.** With a [reader key](#with-a-reader-key): `borgo.ForgetReaders(userID)`, and nothing else. [Without one](#without-a-reader-key): `borgo.Disconnect` and `borgo.Forget(topics...)` for the topics the change touches, or `borgo.ForgetFor(match)` when the account lost access everywhere.
3. **Behind several instances**, has set up once the bus that carries the revocation to all of them: [`FanOutForget` and `DeliverForget`](more-than-one-instance.md#revocations-fanoutforget-and-deliverforget), on a channel only the instances write to.

And the page calls `resubscribe()` where the reader changes without a reload, as [above](#who-is-sent-what).

| What happened | With a reader key | Without |
|---|---|---|
| One person out of one room | `ForgetReaders(user)` | `Disconnect(match)` and `Forget("room:" + room)` |
| One person out of everything: suspended, deleted, a role taken away | `ForgetReaders(user)` | `ForgetFor(match)` |
| Many people at once | `ForgetReaders(users...)` | one `ForgetFor` whose `match` accepts them all |
| Content deleted, or a room closed to everybody | `Forget(topics...)` | `Forget(topics...)` |
| A reader with no borgo session | `Forget(topics...)`; `hub.Forget()` for a kept hub | the same |

#### With a reader key

`borgo.ReaderKey` says, once and before `Serve`, how a session names the account it belongs to. With it a revocation is one call, by the id the app already has:

```go no-check
type Me struct{ UserID string }

func init() {
	borgo.Keep("room:*", borgo.KeepOptions{Events: 256, For: 10 * time.Minute})
	// once, before Serve: the account a session is of
	borgo.ReaderKey(func(me Me) string { return me.UserID })
}

// out of a room, suspended, deleted, a role taken away: the same two steps
func removeMember(ctx context.Context, room, user string) error {
	// 1. stored first: CanSubscribe reads it at the handshakes that follow
	if err := deleteMembership(ctx, room, user); err != nil {
		return err
	}
	// 2. every token of the account ends, and its sockets and streams are
	// closed to come back through CanSubscribe and the guards of their routes
	if err := borgo.ForgetReaders(user); err != nil {
		// with a key declared the error is the bus's: revoked in this
		// process all the same, and not yet in the others
		log.Printf("removeMember: %v", err)
	}
	return nil
}
```

**`borgo.ForgetReaders(keys...)`** ends every resume token of the accounts named - on every kept topic and every kept hub, whichever session and device was given it, with or without a socket open - and closes their sockets, which dial again and pass `CanSubscribe`, and their open streams of kept hubs, which come back through the guard of their route. It needs no `Disconnect` beside it. Nobody else is touched, and no handshake but those accounts' is sent back. With a `FanOutForget` set, the one call does all of that on every instance.

- **What it costs the account** is one refetch on each topic it may still read: taken out of one room, it comes back to its other rooms from the present, and loses nothing a refetch does not bring. A `Disconnect` that closes one of its sockets costs it the same, since with a key that too ends the account's tokens.
- **It can sit behind an action a user repeats.** An account is one of the readers remembered for a day however often it is named. Past `BORGO_REALTIME_KEEP_READERS` of them, 65,536 unset, a name has no topics to cut in its place: every token given so far in the process ends, each reader refetches once, and `borgo_ws_revocations_widened_total` counts it.
- **Only a hash of the key is kept, and sent on the bus.** A token stays made for the session it was given to: declaring a key changes no token, and one is never good under another session of the same account.
- **A session with no key has no account**: an empty key, or a session that does not decode into the type the function takes. It stays a reader by its session, which `Disconnect` and `ForgetFor` reach and `ForgetReaders` does not. The function answers from the session alone, the same for as long as the session lives; if it panics for a session, that session resumes nothing and it is said once in the log.
- **Without a `ReaderKey` it returns an error and does nothing.** Declared twice, or after `Serve`, `ReaderKey` stops the process with [BORGO_E2106](errors.md#borgo_e2106).

With a key declared, `Disconnect` and `ForgetFor` also end the tokens of the account of each socket they close, on every device, and what one reader is replayed in a minute is counted for the account.

#### Without a reader key

An app that cannot name its accounts by a key - or that revokes by something a key does not say, an organisation or a role - makes one of two calls beside `Disconnect`:

```go no-check
// out of one room: the topics the change touches
removeMember(room, user)
borgo.Disconnect(func(me Me, _ []string) bool { return me.UserID == user })
borgo.Forget("room:" + room)

// out of everything: suspended, deleted, a role taken away
suspend(user)
borgo.ForgetFor(func(me Me) bool { return me.UserID == user })
```

- **`borgo.Forget(topics...)`** cuts the history of those topics for everybody: nobody resumes across the moment, and every reader of them refetches once. `Disconnect` beside it closes the sockets that are open; `Forget` is for the same person on another device, under another session, with a token of its own and no socket for `Disconnect` to find. It is also the call for content that must be gone, and the only one for a reader with no borgo session.
- **`borgo.ForgetFor(match)`** ends every token of the sessions `match` accepts - on every kept topic and every kept hub, whichever device holds them, with or without a socket open - and closes their open sockets as `Disconnect` does, and their open streams of kept hubs, so it needs no `Disconnect` beside it. Nobody else is touched. It reports how many sockets it closed.

In an app with [tenants](tenancy.md) these are `ForgetReadersIn`, `ForgetForIn`, `DisconnectIn` and `hub.ForgetIn`, which take the context that says whose readers.

`ForgetFor` keeps a function, for a day, and asks it whenever a handshake or a stream comes back with a position and a session. A function can be neither merged with another nor sent to another instance, and that is what its rules come from:

- **One call for many accounts.** 256 calls of one day are remembered. The 257th ends every token given so far in the process - each reader refetches once, and `borgo_ws_revocations_widened_total` counts it - so a job that suspends 300 users makes one call whose `match` accepts them all, not 300.
- **Never behind an action a user can repeat** without a limit of the app's: 257 requests would end the resume of every reader, and each call sends back every handshake in flight, as a `Disconnect` does.
- **In every instance.** `match` crosses no bus: send the change on the app's bus and call `ForgetFor` in each.
- **`match` answers from the session alone, quickly, the same for the whole day, and must not panic.** One that panics for a session counts as accepting it - that session's resumes do not recover - and is said once in the log.
- **A session that does not decode into the type `match` takes is never matched, and neither is a reader with no session.** The call returns 0 for those as it does when no socket was open, so 0 does not say that nobody was there to revoke. In an app whose `CanSubscribe` does not read borgo's session, `Forget` is the call.

#### What holds either way

**Store the change first, and have `CanSubscribe` read what was stored.** A socket closed by `Disconnect` dials again within a second. If `CanSubscribe` answers from a replica that lags, or from a cache that still holds the old row, that handshake is let back in: it is not among the sockets the call closed, so nothing closes it again, and it is sent everything from then on. That weakness is as old as `Disconnect`; a kept topic adds nothing to it while the reader's tokens are ended, which is one more reason to make the calls above. In `CanSubscribe`, read membership from the primary, or drop the cached row before the call.

`Forget` is narrower than `Disconnect` towards the handshakes being judged while it runs: one that asks for a topic it names is sent back to dial again, since the answer it holds may be of before the change, and every other handshake of the process is let in as if nothing had happened. So a `Forget` an ordinary user can cause - leaving an open room - delays nobody outside that room.

**Behind several instances a revocation has to reach the one that gave the token.** [`borgo.FanOutForget` and `borgo.DeliverForget`](more-than-one-instance.md#revocations-fanoutforget-and-deliverforget) carry it over the app's bus, and without a bus it does not get there. What crosses: `ForgetReaders`, whole; the topics of a `Forget`; and the readers whose sockets a `Disconnect` or a `ForgetFor` closed, whose sockets the other instances close too. What does not: the function of a `ForgetFor`, and `hub.Forget()` - call those in each instance. A `Forget` closes no socket anywhere: a member removed through an instance where they had no socket open is still connected to another, and for a kept topic that socket has to be closed too - `ForgetReaders` does it, and without a key the app calls `Disconnect` in each instance. Whoever can write to the bus can revoke: give the channel to the instances alone, or set `BORGO_REALTIME_BUS_KEY` - unset by default, the same 32 bytes or more in every instance - and `DeliverForget` takes no message that is not signed with it.

**A kept hub** is revoked by the same calls: `ForgetReaders` and `ForgetFor` end the account's ids and its open streams, and nobody else's. [`hub.Forget()`](#a-hub-that-can-be-resumed) ends every stream of the hub, and is for a change that touches everybody it serves.

### What a history holds

A history holds whatever was sent on its topic, for as long as `For` says. Three things follow that are the app's to decide:

- **Give a kept topic a `CanPublish`.** Whoever may publish to a topic fills its history: `Events` events from one member push out everything the others would have resumed from, and they are told `recovered: false`. Nothing is lost that a refetch does not bring back, but a member can do it on purpose, and there is no publish rate of borgo's to stop them. A kept topic only the server writes to has no such member. And where a member may write to any name under a kept pattern, each name they write to once is a history nobody holds: past `BORGO_REALTIME_KEEP_TOPICS` of those the longest quiet is dropped, which is somebody else's, and its reader is told `recovered: false`. A `CanPublish` that admits only the names that exist - the rooms in the database - closes that too.
- **Keep passing events on a topic of their own.** `typing`, a cursor, a presence ping: on a kept topic each takes a place in the history a message would have had, and each is replayed to whoever comes back. Send them on a topic no `Keep` names - `room:7` kept, `room-live:7` not.
- **Content the app deletes stays in the history until `For`.** A message removed from the database is still replayed to a member who was away when it was sent. Where it has to be gone, call `borgo.Forget` for its topic after the delete: the whole history of the topic is let go of and its readers refetch once. There is no call that takes one event out: an app is never told the position its event was given, and a history with a hole in it could not tell a reader it was sent everything.

### What bounds a history

Everything kept is in memory, in the process, and gone when it exits.

| Bound | Default | Set by |
|---|---|---|
| Events of one topic | — | `KeepOptions.Events`, 1 to 8192 |
| Age of an event, and of the numbering of a topic nobody holds | — | `KeepOptions.For` |
| Bytes of one topic | 1 MiB | `KeepOptions.Bytes`, 2 MiB at most |
| Bytes of every kept topic of the process | 64 MiB | `BORGO_REALTIME_KEEP_BYTES` (`0` for no bound) |
| Kept topics nobody holds, of the process | 10,000 | `BORGO_REALTIME_KEEP_TOPICS` (`0` for no bound) |
| Readers whose tokens were ended, remembered for a day each | 65,536 | `BORGO_REALTIME_KEEP_READERS` (`0` for no bound); past it a revocation cuts the topics of the sockets it closes, for everybody |
| What the replays of one handshake carry, whatever its topics | 2 MiB and 8192 events | half of what a socket may have unread |
| What one reader is replayed in a minute, over all its handshakes | 8 MiB and 32768 events | four full handshakes; a reader is an account where `borgo.ReaderKey` names one, a session otherwise, and an address where the handshake carried no session |

What is counted for an event is its frame and the 40 bytes of its place in the history, in a topic's bytes and in the process's; a history that holds no event holds no memory but its name. An event larger than its topic may keep is delivered and numbered, and empties the history: the next resume is told it did not recover. Past the bytes of the process, the largest histories are emptied first - of those about one size, the one that holds most, and of two that hold the same the longer quiet - so an account that fills the topics it may write to loses its own before a quiet room loses anything, and gains nothing by writing them last. The relay cannot tell whose a topic is: a room as full as the fullest goes with them, and what keeps one account from filling the memory at all is a `CanPublish` on the kept patterns, and a `Bytes` that lets the topics the app expects fit `BORGO_REALTIME_KEEP_BYTES`. The number of topics bounds the histories nobody holds - the ones a reader that lost its connection is about to come back for: past it the longest quiet goes. A topic a socket holds is never dropped, since its numbers would start again under it, and is not counted: the sockets bound those. A resume that would carry more than one handshake may is not recovered. A subscriber too slow for its queue is closed as before, and now comes back with its position.

On `/metrics`: `borgo_ws_kept_topics` and `borgo_ws_kept_bytes`; `borgo_ws_resumes_total{result}`, by how each resume ended - `recovered`, `too_old`, `epoch`, `token`, `cut`, `too_large` - which is the measure of whether the bounds fit the app (many `too_old`: a larger `Events` or a longer `For`); `borgo_ws_replayed_events_total` and `borgo_ws_replayed_bytes_total`; `borgo_ws_kept_evicted_topics_total` and `borgo_ws_kept_evicted_bytes_total`; `borgo_ws_revocations_widened_total`, the revocations that cut a whole topic because they could not be kept for one reader.

Who shares the minute's replay is worth knowing before it surprises somebody:

- **With `borgo.ReaderKey`** it is the account's, over all its sessions and devices: ten tabs that come back together share 8 MiB, and those past it are told `recovered: false` and refetch.
- **Without a key** it is the session's, and an account that signs in again has a new one: there, the bound that holds is the handshake limit of the address.
- **With no borgo session** - an app whose `CanSubscribe` reads something else - it is the address's, as `ByClient` counts one: a `/64` for IPv6, and whatever a trusted proxy says in `X-Forwarded-For`. Everybody behind one NAT, or behind a proxy that is not listed as trusted, shares one 8 MiB a minute, and any of them can spend it by resuming one old position four times: the others refetch. Nothing is lost, but for such an app with many readers behind one address the replay is not something to count on.

### What it does not do

- **It does not survive a restart and does not span instances.** Each process numbers what it delivers, under epochs of its own: after a deploy, or for a client that lands on another instance, every resume is `recovered: false` once and the page refetches - the behaviour of 1.x, as the worst case and no longer the only one.
- No acknowledgement from the browser and no delivery guarantee to a client that never comes back. The database is the truth; an event should carry an id the app can de-duplicate by, since a refetch and a live event can report the same change.
- No order across topics, no history for a subscriber that was never there - a first join starts at the present - and `__count` is not kept.
- The position lives in the page's memory: a reload is a first join.

### A hub that can be resumed

An `SSEHub` is kept the same way, and the browser needs nothing: `EventSource` resumes by itself.

```go no-check
var feed = borgo.NewSSEHub()

func init() { feed.Keep(borgo.KeepOptions{Events: 256, For: 10 * time.Minute}) }
```

Every event of a kept hub carries an `id`, and the stream says one before its first event, so a browser that drops at any moment comes back with `Last-Event-ID`. It is then sent what it missed, in order - or one event named `borgo-reset`, with `{}` as data, which is the moment to ask for the state:

```ts no-check
const source = new EventSource("/api/events");
source.addEventListener("borgo-reset", () => refetch());
```

The id is the position and the hub's token together, made for the session the request carried: a new reader that writes an earlier number into `Last-Event-ID`, or sends another reader's id, is reset and sent nothing of the history. `Last-Event-ID` is the browser's to send, and no script can take it back from an `EventSource`: a page that changes who is signed in without a reload closes its `EventSource` and makes a new one, which starts with no id. With borgo's session an id of the reader before is reset anyway; where the route's guard reads something else, every reader is "nobody" to an id, as [above](#who-is-sent-what), and the new `EventSource` is what keeps one reader's place from the next. `feed.Forget()` is the cut of a hub, for the moment somebody stops being allowed the stream. It lets go of what the hub holds, ends every id given so far, and ends the streams that are open - all of them, since a hub has no way to end one reader's. Each `EventSource` comes back by itself, through the route that serves the hub and the guard in front of it: whoever is no longer allowed is refused there, and everybody else is sent `borgo-reset` once and reads on. Store the change before the call, and behind several instances make the call on each.

That is one call for as many requests through the guard as the hub has streams, and as many refetches by the pages. Each stream is told a delay of its own before it is ended - a `retry:` between one and six seconds - so they come back spread out and not in one instant; a socket the relay closes to dial again has always come back after a delay of its own, half a second to a second. Even so, `hub.Forget()` is for a change that touches everybody the hub serves, and never belongs behind something one user can repeat. For one account, [`borgo.ForgetReaders`](#when-someone-loses-access) ends that account's streams and ids and nobody else's. A stream of a kept hub that does not keep up is no longer skipped past in silence: it reads late, from the history, or is sent `borgo-reset` when the hub no longer holds what it missed. `Bytes` bounds a hub as it bounds a topic, except that the latest event is always held; a hub is the app's own and is not counted in the bounds of the process. `borgo_sse_resumes_total{result}` counts `recovered` and `reset`.

## One socket for a page

New in 1.6. Each `subscribe` opens a socket of its own. A page made of parts that each subscribe - a sidebar, a room, a bell - can hold one instead:

```tsx
"use client";
import { useEffect } from "react";
import { subscribe } from "borgo-framework";

export function Bell({ userId, onRing }: { userId: string; onRing: () => void }) {
  useEffect(() => {
    const channel = subscribe(`user:${userId}`, () => onRing(), { shared: true });
    return () => channel.close();
  }, [userId, onRing]);
  return null;
}
```

What subscribes in one go, as the effects of one render do, dials together. A topic the page already holds is joined with no socket at all: the callback gets `onOpen` and the last `__count`, and both parts hear every event. Closing one leaves that topic and keeps the others; closing the last closes the socket. A topic `CanSubscribe` refuses ends its own subscription, and the others dial again without it.

A new topic later, a room the reader moves to, dials a socket of its own, because a topic is judged at a handshake, with the session of that moment, and never added to a socket already open. When sockets drop, they come back as one.

It is asked for, not the default, because it can be seen: the page counts once in `__count` and in `Subscribers` however many of its parts hold the topic; the socket is dialled after the running code rather than during the call; `onOpen` comes with the relay's first word, up to a twentieth of a second after the connection; and the topics share one send queue, so a page too slow for a busy one loses the connection of them all. The code behind it is a file of its own, fetched by the first subscription that asks; if it cannot be fetched, that subscription opens a socket of its own.

## Taking the connection

A Go handler can take its connection from the server - for a protocol of its own, or a websocket library that wants the socket - through the writers borgo puts around it. `w.(http.Hijacker).Hijack()`, `http.NewResponseController(w).Hijack()` and `borgo.Hijack(w)` are one call with one guard, on an api served alone, on the public port and under `borgo.Middleware` on a server of yours:

```go no-check
func tunnel(w http.ResponseWriter, r *http.Request) {
	if why := borgo.OriginRefusal(r); why != "" { // the relay's own same-origin rule
		http.Error(w, why, http.StatusForbidden)
		return
	}
	conn, rw, err := borgo.Hijack(w)
	if err != nil {
		// nothing was taken: the response is still there to answer on
		http.Error(w, "cannot upgrade", http.StatusInternalServerError)
		return
	}
	defer conn.Close()
	// the connection is the handler's: framing, deadlines and closing included.
	// Read through rw.Reader, never conn: the bytes the client sent right
	// behind its request - its first frame - are already in that reader
	line, err := rw.Reader.ReadString('\n')
	_, _ = line, err
}
```

The connection that comes back is borgo's wrapper around the real one, which is how closing it gives its place back: `conn.(*net.TCPConn)` and `conn.(*tls.Conn)` do not hold. `conn.(interface{ NetConn() net.Conn }).NetConn()` is the connection underneath, for a socket option or a `ConnectionState()`; close the wrapper and not that one, or the place is held until the wrapper is collected.

**From `Hijack` on, the handler is a server.** Everything borgo does for a response is done to a response, and there is none any more. A taken connection has:

- **no deadline.** `BORGO_READ_TIMEOUT`, `BORGO_WRITE_TIMEOUT` and the idle timeout are cleared as the connection is handed over. A silent client holds it until the handler sets a deadline of its own (`conn.SetDeadline`) or closes it.
- **no limit on what it reads.** `BORGO_MAX_BODY` and `Bind`'s cap bound a request body; what arrives on the connection afterwards is the handler's to bound.
- **no security headers, no gzip, no cookie guard.** Whatever the handler writes is what the client reads: a `101` it writes by hand carries the headers it wrote, and no others.
- **no place in `BORGO_MAX_INFLIGHT`, no handler timeout, no panic answer.** The place is given back and the clock of `BORGO_HANDLER_TIMEOUT` stopped at the moment of the hijack, whether the handler returns and leaves the connection to a goroutine or serves it until it ends, as a websocket library does. A panic after the hijack is logged and counted, and closes the connection - there is no response to put a `500` on.
- **no CSRF check of its own.** The checks that run before a handler still ran: `api/middleware.go`, the body limit, a rate limit, and on the front the CSRF rule on an unsafe method (an api served alone has no CSRF rule at all: nothing there mints the cookie). But an upgrade is a `GET`, which the CSRF rule does not cover, and a browser attaches the visitor's cookies to a websocket handshake from any page of any site. `borgo.OriginRefusal(r)` is the rule `/ws` admits a handshake by; a handler a browser can reach calls it first.
- **one line in the logs.** The request is recorded once, when the handler returns: status `101` and `hijacked: true` in the access log, `101` in the counters and the trace. For a handler that returns and keeps the connection, the bytes and the duration are the request's and not of what followed; for one that serves the connection before it returns, the line is written when the connection ends and its duration is the connection's.
- **no tie to the session.** A connection taken by a signed-in visitor stays open after the sign-out, after the session is revoked and after it expires: the relay's sockets have `borgo.Disconnect`, a handler's connection has only the handler. One that carries a visitor's data keeps the connections it holds by user and closes them when the session ends, or checks the session again as it goes.

What is left is a count and an end. The process holds `BORGO_MAX_HIJACKED` taken connections at once (1,000 unless set, `0` for no limit) - one number for every server in the process - and `borgo_hijacked_connections` on `/metrics` says how many are held; closing the connection gives the place back, and so does dropping it, when it is collected. One client address holds a tenth of that number at most (100 of the default), and each taken connection also counts against its `BORGO_MAX_CONNECTIONS_PER_CLIENT`, with its relay sockets and event streams: without that, a thousand silent connections from one machine would be every place there is. And the server's `Shutdown` closes every connection its handlers took and still hold - `net/http` neither waits for them nor closes them - all at once, waiting two seconds for a slow close before it closes the connection underneath. `srv.Close()` is not a shutdown: on a server of yours it runs no hook and closes none of them. (On a server borgo did not start, the shutdown is armed by the first connection a handler takes; that first one, taken while `Shutdown` is already running, is the one case it does not close.)

Not every upgrade is a handler's. The relay's `/ws` and an upgrade the front or a [mirror](mirror.md) passes on to the render service or the origin - a websocket a TypeScript route opens, `/ws` through a mirror - go through the same guard and are counted as before 2.0: not against `BORGO_MAX_HIJACKED`, not recorded as `hijacked`, and a `Set-Cookie` the app's middleware staged is sent on their `101`.

**When the answer is no.** The response is untouched after any of these, and completes as if nobody had asked:

| The error | When | Code |
| --- | --- | --- |
| `borgo.ErrCommitted` | the response has begun: a status, a byte of body, a flush, or a `Set-Cookie` staged in the header. An early `103` does not count | [`BORGO_E3101`](errors.md#borgo_e3101) |
| `borgo.ErrBodyUnread` | the request has a body the handler did not read to its end: those bytes would be the first frame the handler's protocol reads | [`BORGO_E3102`](errors.md#borgo_e3102) |
| `borgo.ErrTooManyHijacked` | `BORGO_MAX_HIJACKED` connections are held | [`BORGO_E3103`](errors.md#borgo_e3103) |
| `borgo.ErrTooManyFromClient` | the client's address holds its share: a tenth of `BORGO_MAX_HIJACKED`, or `BORGO_MAX_CONNECTIONS_PER_CLIENT` | [`BORGO_E3105`](errors.md#borgo_e3105) |
| an error that is `http.ErrServerClosed` | the server is shutting down | [`BORGO_E3104`](errors.md#borgo_e3104) |
| an error that is `http.ErrNotSupported` | the request came over HTTP/2: a stream has no connection to take | |

`borgo_hijacks_total{result=...}` counts each ending: `ok`, `committed`, `body`, `cap`, `client`, `shutdown`, `unsupported`. After a hijack the old writer is inert: a `Write` or a `Flush` on it answers `http.ErrHijacked`, and nothing a writer had staged reaches the connection. Bytes the client sent behind the request - a pipelined second request, the first frame of its protocol - are in the `bufio.Reader` that comes back, as with `net/http`; borgo never serves them as a request.

This is for a library or a protocol of the app's own. `/ws`, `Push` and `subscribe` remain borgo's realtime, and a page action or a TypeScript route runs in the render service, where there is no connection to take.

## Honest limits

- **One process.** `Push`, the hubs and the relay reach the sockets of the process that holds them. Behind several instances, a subscriber connected to another one never sees the event, unless the instances share a bus: since 1.1 `borgo.FanOut` hands every `Push` to a function of yours in place of the local sockets, and `borgo.Deliver` is what each instance calls with what the bus brought. borgo does not choose the bus. [More than one instance](more-than-one-instance.md#websocket-topics-fanout-and-deliver) has the recipe, built on Postgres `LISTEN`/`NOTIFY`. `Subscribers`, `Disconnect`, the `__count` event and an `SSEHub` stay per process either way.
- **Open connections are counted.** A request is bounded by its timeouts; a socket and an event stream are held for as long as the other side likes, each with goroutines and a send queue of its own. The process holds 10,000 of each at once — `BORGO_MAX_SOCKETS`, `BORGO_MAX_STREAMS`, `0` for no limit — and answers the next one `503` with `Retry-After`, which `subscribe` and `EventSource` both come back from by themselves. For a socket that answer comes before `CanSubscribe` is asked, so a flood of handshakes at the limit costs your store nothing. `borgo.SSE` returns `ErrTooManyStreams` beside it.
- **The relay is not a message broker.** Unless a topic is [kept](#a-topic-that-can-be-resumed), a subscriber that was offline missed what happened: nothing is held, nothing is replayed. A kept topic replays a bounded, recent history across a disconnect - not across a restart, and not from one instance to another. Either way there is no delivery guarantee and no order across topics: a client that must not miss an event needs a way to re-fetch state, which is what the SSE example above does by refetching rather than applying a delta, and what `recovered: false` asks for.
- **Authorization is per topic and yours.** `CanSubscribe` is the whole rule: a topic it admits is public to everyone it admits, and a name is not a secret — scope by the session, not by an unguessable id. The check is made once, at the handshake, so a revocation reaches a socket at its next handshake and not before; `borgo.Disconnect` is how the handler that revoked something makes that handshake happen now.
- **Limits are enforced**: 32 topics per client, 128 characters per topic name, 1 MB per message, and a same-origin check on the upgrade — scheme *and* host, and an absent `Origin` is a refusal, not a pass. That changed in 0.21: skipping the check for a request with no `Origin` meant the one header an attacker can simply omit turned the check off. Browsers always send one, so this costs them nothing; a non-browser client — including bun's own `WebSocket` — is now refused, and `BORGO_WS_ALLOW_NO_ORIGIN=1` is how you take that back, along with every other originless caller (Go reads it since 0.30, with the grammar of every other boolean: `yes` refuses the boot). Behind a proxy that terminates TLS, `X-Forwarded-Proto` supplies the scheme from a peer in `BORGO_TRUSTED_PROXIES`; the nginx config `borgo deploy init` writes already sets it. See [security](security.md#realtime-surface).
- **A topic containing a comma is refused**, on subscribe and on publish alike. The comma separates topics in the relay protocol, so one embedded in a name used to connect, report its subscriber counts, and deliver nothing — the worst shape a defect can take, because everything looks like it is working. `subscribe()` now refuses it before opening a socket, throwing with the topic in the message, so the mistake is a stack trace at the call site rather than a connection that closes. It also refuses an empty topic, one padded with whitespace — which fail the same silent way: the relay trims the name, the client filters on the untrimmed one, and nothing is ever delivered — and one over 128 characters, which the relay would answer `400` to and the client would otherwise redial forever. The server refuses the comma too, and logs it, for anything that reaches `/ws` without going through `subscribe()`; a `borgo.Push` to such a topic returns an error naming it.
- **Reconnection is exponential and capped** at 30 seconds. After a long outage a client can be up to half a minute behind before it even tries; a page that must feel live should refetch on reconnect rather than trusting the gap was empty: `subscribe(topic, onEvent, { onOpen })` is told each time the socket joins, and `onOpen({ reconnected: true })` is the moment to ask for what was missed - unless the subscription [resumes](#a-topic-that-can-be-resumed) and `recovered` is `true`, when it is delivered right after that `onOpen`, before anything new.
- **SSE holds a connection per subscriber.** That is cheap in Go, but it is not free at the proxy in front of you: make sure it does not buffer, and does not cut idle connections shorter than your ping interval. [`borgo deploy init nginx`](deploy.md#borgo-deploy-init) writes a config that gets both right.
- **borgo's own front is not one of those proxies.** An `/api` event stream is written by the process that answers the public port, so nothing between your handler and the socket buffers it or holds a slot for it.

## Streams and server timeouts

`borgo.Serve` runs a hardened `http.Server`: `ReadHeaderTimeout` (5s) cuts off slow-header clients, `IdleTimeout` (2m) reclaims kept-alive connections. The public port's read and write timeouts (a minute each) are deadlines on *progress*, not on the whole request: every byte read or written moves them, so a slow upload that keeps arriving and a document that keeps streaming are never cut, and a client that stops is. An api served alone leaves both at `0`. Request-body abuse is bounded by `Bind`'s 1 MB cap and `BORGO_MAX_BODY` (see [the typed bridge](typed-bridge.md#typed-request-bodies)). A WebSocket is hijacked from the server at its handshake and keeps deadlines of its own: a ping every 30 seconds, and a socket that says nothing for two minutes is closed. All four knobs have env overrides (`BORGO_READ_HEADER_TIMEOUT` and friends — see the [environment reference](deploy.md#environment-reference)), and if you do set a write timeout, `borgo.SSE` clears the deadlines on its own connection, so event streams outlive it by design.

Nothing sits in front of Go on this path any more: an event stream is written by the process that answered the public port, and the deadline that could cut it (`BORGO_WRITE_TIMEOUT`, a minute on the public port) is cleared by an event stream at its first byte, and `borgo.SSE` then bounds each of its own writes at 10 seconds. The read deadlines bound what a client *sends* and cannot reach a stream — see [security](security.md#request-limits-and-timeouts).

### A starved render service no longer cuts a stream

Through 0.2x, heavy CPU load on the Bun front server could cut a live stream, and the client could not tell. It was measured and written down rather than chased, because it was not fixable in that design: the stream and the renders that starved it shared one event loop.

**Measured on 0.30.** A page whose loader reads 600,000 rows from a Go route, rendered in waves of 24 and then 48 concurrent requests for 44 s ([the harness and every run](../bench/results/spikes/starve-0.30/README.md)); beside them, an `SSEHub` stream from Go held silent but for its pings, and a page streamed by the render service whose `<Suspense>` boundary resolves after 45 s. Once the last wave has ended - at 45 s or a few seconds past it - a Go route publishes one event. In seven runs at the default timeouts, neither stream was ever cut:

- **The Go stream** delivered its event every time. The render service's load never reaches it: it is written by another process. (The runs below time it from 45 s rather than from the publish, so their "+6.2 s" includes the last wave still running; an instrumented rerun saw the event 8 ms after it was published.)
- **The page stream** arrived whole every time - the same 1519 bytes an idle server sends, ending in `</html>` - its last chunk at most 2.6 s late in these runs. The renders around it took 1.8 to 8.3 s each at 24 concurrent and 14.7 to 17.0 s at 48; the render service is saturated, and its stream waits for a turn rather than being cut.

No timer of the Go front measures a quiet stream: `BORGO_WRITE_TIMEOUT` is re-armed before every write, so it cuts a client that stops reading, never a page that is slow to say its next word. **Before 0.30**, for the record: twenty-four concurrent renders of the same payload against a silent stream truncated it once in two runs, after an event-loop stall of some twenty seconds, with the client holding `200 OK` and no terminating chunk - and a longer stall did not, which is what made it impossible to bound.

**Why no version of that design closed it.** The keep-warm is a JavaScript timer, so an event loop with no turn to give cannot run it. The only alternative — arm a long deadline and lower it when the response ends — is not available, because a `server.timeout` applied after the exchange is over does not take effect at all. Closing this would need a bound bun enforces from outside the loop, which bun does not expose.

**How it presented, before 0.30.** A truncated `200` that `EventSource` silently reconnects from, indistinguishable from a complete response unless you are counting bytes. If you are diagnosing gaps in a feed under load on a version before 0.30, this is a candidate; the practical mitigation is the ordinary one — keep long CPU-bound renders off the process serving your streams. A heartbeat is worth having regardless, since any byte written re-arms the deadline — but it is written by the same event loop, so it does not help while that loop is the thing being starved.
