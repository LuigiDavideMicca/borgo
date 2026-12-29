# More than one instance

What this covers: what a borgo process keeps to itself, what that means when two or more of them run behind a load balancer, and what an app does about each. One instance needs none of this page.

A borgo instance is the pair `borgo start` supervises, the Go front and its render service. [The two halves stay on one machine](deploy.md#two-containers-the-split) - one container, or two joined by a directory - so scaling out is running more pairs, each with its own public port, behind something that spreads requests over them. borgo has no cluster mode and no shared state of its own: an instance does not know the others exist. Everything below follows from that.

## What is shared and what is not

| What | Where it lives | With several instances |
| --- | --- | --- |
| Sessions | the signed cookie | work on any instance that has the same `SESSION_SECRET` — [sessions and the key](#sessions-and-the-key) |
| The CSRF token | a cookie, echoed by the request | works on any instance: nothing is kept on the server |
| WebSocket topics, `borgo.Push` | the relay, in memory | `Push` reaches the sockets of its own instance — [FanOut and Deliver](#websocket-topics-fanout-and-deliver) |
| `borgo.Subscribers`, `borgo.SubscriberCount`, `borgo.Disconnect`, `borgo.Coalesce`, the `__count` event | the same relay | each answers for the sockets of the instance it runs in |
| `borgo.Keep`, `borgo.Forget`, the revocation a `borgo.Disconnect` makes | the same relay | a history, and the tokens to resume it, are of the instance that gave them; a revocation reaches the others through a bus — [revocations](#revocations-fanoutforget-and-deliverforget) |
| `borgo.SSEHub` | memory | `Publish` reaches the streams of its own instance — [event streams](#event-streams) |
| The page cache, `borgo.Revalidate` | memory, and the instance's own disk | one copy per instance, dropped per instance — [cached pages](#cached-pages); a CDN in front is purged from whichever instance revalidated ([behind a CDN](cdn.md#invalidation-out-to-the-cdn)) |
| The sign-in limit, `borgo.Limit` | memory | counted per instance — [limits](#limits-counted-in-memory) |
| `borgo.Uploads` | a directory on local disk | a file is on the instance that saved it — [uploads](#uploads) |
| A map in your own code: a revocation cutoff, a rate limiter | memory | per instance, like borgo's own |
| Background jobs, package `jobs` | the `borgo_jobs` table | shared: each job is run by one instance — [background jobs](#background-jobs) |
| Scheduled jobs, `borgo.Cron` | memory, or the `borgo_cron` table with a store | without a store every instance runs every time; with one, each time is run by one instance — [scheduled jobs](cron.md#one-run-across-every-instance) |
| The database | wherever it is | shared, which is why it is the usual answer to the rows above |

The caps a process puts on itself — `BORGO_MAX_SOCKETS`, `BORGO_MAX_STREAMS`, `BORGO_MAX_HIJACKED`, `BORGO_MAX_INFLIGHT`, `BORGO_HASH_SLOTS` — are per instance too, and that is what they are for: each bounds what one process holds.

## Sessions and the key

A session is a cookie signed with `SESSION_SECRET`, verified by the Go front of whichever instance receives the request, with no lookup anywhere. Give every instance the same key and a session written by one is read by all. Give them different keys and a visitor is signed in on one instance and anonymous on the next, request by request.

What an app adds on top is not automatically shared. A [`CheckSession`](auth-and-sessions.md#revoking-sessions) that reads a map in memory revokes on the instance that recorded the cutoff and nowhere else: keep the cutoffs in the database.

Rotating the key has one more step than [on a single instance](deploy.md#rotating-the-session-key), because a rolling restart has both generations running at once. An instance still on the old configuration cannot read a session the new key signed, so for the length of the rollout a visitor who signed in on a new instance is anonymous on an old one. To avoid that, let every instance learn the new key before any instance signs with it:

1. On every instance, add the new key to `SESSION_SECRET_PREVIOUS` and leave `SESSION_SECRET` as it is. Roll that out. A key in that list verifies and never signs, so nothing changes yet, and every instance can now read both.
2. Swap them: the new key becomes `SESSION_SECRET`, the old one goes to `SESSION_SECRET_PREVIOUS`. Roll that out. Whichever instance a request reaches during the rollout reads both keys.
3. Take the old key out once the longest session it signed has run out.

## WebSocket topics: FanOut and Deliver

The relay is in the process. `borgo.Push` hands an event to the sockets that process holds, and with two instances behind a balancer half the subscribers of a topic hear nothing. The cure is a bus every instance can publish to and listen on — Postgres `LISTEN`/`NOTIFY`, Redis, NATS — and borgo does not choose one. It provides the two ends:

- **`borgo.FanOut(send)`** sets where `Push` sends an event. With one set, `Push` checks the event as it would at delivery — the topic, the size, that the data encodes — hands it to `send` with the data already JSON, and returns what `send` returns. It delivers nothing itself.
- **`borgo.Deliver(topic, event, data)`** gives an event to the sockets of this process and to no bus. It is what the listening end calls with what the bus brought.

So every event takes one road: out through the bus, and back to every instance, the sender among them. An instance that cannot reach the bus fails its `Push`, and the handler that called it knows, instead of telling half the room.

Here are both ends on Postgres. What borgo needs is the same on any bus:

```go
// what crosses the bus: one event, as Push encoded it
type busEvent struct {
	Topic string          `json:"t"`
	Event string          `json:"e"`
	Data  json.RawMessage `json:"d"`
}

// Notify is the sending half of the bus: one payload to every listener.
type Notify func(ctx context.Context, payload string) error

// NOTIFY refuses a payload of 8000 bytes or more
const notifyLimit = 7999

// fanOutOver makes every borgo.Push of this process a NOTIFY
func fanOutOver(notify Notify) {
	borgo.FanOut(func(topic, event string, data json.RawMessage) error {
		payload, err := json.Marshal(busEvent{Topic: topic, Event: event, Data: data})
		if err != nil {
			return err
		}
		if len(payload) > notifyLimit {
			return errors.New("the event " + topic + "/" + event + " is too large for NOTIFY: push an id and let the page fetch the rest")
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return notify(ctx, string(payload))
	})
}

// received is what the listening half calls with each payload it is handed
func received(payload string) {
	var e busEvent
	if err := json.Unmarshal([]byte(payload), &e); err != nil {
		log.Printf("bus: a payload that is not an event: %v", err)
		return
	}
	if err := borgo.Deliver(e.Topic, e.Event, e.Data); err != nil {
		log.Printf("bus: %v", err)
	}
}
```

The sending half is one statement, and `database/sql` is enough for it, with any Postgres driver:

```go no-check
notify := func(ctx context.Context, payload string) error {
	_, err := db.ExecContext(ctx, "select pg_notify('borgo', $1)", payload)
	return err
}
fanOutOver(notify) // in main, before borgo.Serve
```

The listening half is the driver's, and it is not shown here because `database/sql` has no call for it: a pool hands out connections and takes them back, and `LISTEN` belongs to one connection that stays open and waits. Each Postgres driver has its own way to hold such a connection and be told of a notification — `WaitForNotification` on a connection in pgx, a `Listener` in lib/pq. Whichever it is, the loop around it has four duties:

- open a connection of its own, outside the pool, and issue `LISTEN borgo`;
- call `received(payload)` for each notification;
- when the connection drops, reconnect with a pause and issue `LISTEN` again — a notification sent while nobody was listening is gone;
- run in a goroutine started from `main`, and stop when the process does.

What this gives, and what it does not:

- **The 8000 bytes are Postgres's.** A `NOTIFY` payload must be shorter than that in the default configuration, and the envelope above spends a few dozen of them. A socket can carry 1 MB; the bus cannot. The check above turns an event that would not fit into an error from `Push`, and the fix is the one borgo's own message for a large event names: push an id, and let the page fetch the rest.
- **A `Push` is now a round trip to the database**, on the request that made it. A database that is slow makes `Push` slow, and one that is down makes it fail.
- **No delivery guarantee, as before.** The relay never had one, and the bus adds a second place to miss an event: an instance whose listening connection was down has subscribers who missed what was sent meanwhile and whose sockets never closed, so their `onOpen({ reconnected })` did not fire. A page that must not miss an event refetches on a timer or on its next action as well. A topic kept with [`borgo.Keep`](realtime.md#a-topic-that-can-be-resumed) is numbered and kept by each instance for itself: a subscriber that reconnects to the instance it left recovers what it missed there, and one that lands on another is told `recovered: false` and refetches - never handed another instance's numbers as its own. What does have to cross is a revocation: [below](#revocations-fanoutforget-and-deliverforget).
- **A connection pooler in transaction mode does not carry `LISTEN`.** The listening connection goes to Postgres directly, or through a pooler in session mode.
- **Only `Push` and `PushEach` are fanned out.** An event a browser publishes with `channel.publish` is relayed to the sockets of the instance that received it and is not handed to `FanOut`. Where every subscriber must see what a browser sends, send it through a Go route that calls `Push`.
- **Authorization does not change.** `CanSubscribe` is asked by the instance a socket connects to, with the session, as on one instance; what crosses the bus is events for topics, and each instance delivers them to the sockets it already admitted.
- **`borgo.FanOut(nil)` removes it**, and `Push` delivers to this process's sockets again. A test that wants no bus calls nothing.

### Revocations: FanOutForget and DeliverForget

New in 2.0, and only for an app that [keeps topics](realtime.md#a-topic-that-can-be-resumed). A history is of one instance, and so is the token a reader resumes it with. `borgo.Forget`, and the revocation a `borgo.Disconnect` makes, change what the instance they run in honours, and no other:

1. A reader holds the token instance B gave for `room:7`. Their phone enters a tunnel.
2. They are removed from the room. The request lands on instance A, which calls `Disconnect` and `Forget("room:7")`. B has heard nothing.
3. Let back in within `KeepOptions.For`, they reconnect to B with the position they had, and B sends what was said in the room while they were out of it.

The same bus closes it, with two ends of its own:

- **`borgo.FanOutForget(send)`** hands `send` every revocation of this process, after it was made here: the topics a `Forget` cut, and the readers a `Disconnect` closed - each as the hash a socket is remembered by. No session, no cookie and no event is in it.
- **`borgo.DeliverForget(cut)`** makes in this process a revocation the bus brought: the topics are cut, and the readers resume from no token given so far. What an instance sent itself is passed over when it comes back.

```go no-check
// in main, before borgo.Serve
borgo.FanOutForget(func(cut json.RawMessage) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err := db.ExecContext(ctx, "select pg_notify('borgo_forget', $1)", string(cut))
	return err
})

// what the listening half calls with each payload of LISTEN borgo_forget
func forgotten(payload string) {
	if err := borgo.DeliverForget(json.RawMessage(payload)); err != nil {
		log.Printf("bus: %v", err)
	}
}
```

What this gives, and what it does not:

- **One call revokes everywhere.** The handler that stores the change calls `Disconnect` and `Forget` as on one instance.
- **Here first, then the bus.** Unlike a `Push`, a revocation is not routed through the bus: it holds in the process that made it whatever the bus does. `Forget` returns the error of `send`; `Disconnect`, which returns a count, logs it.
- **Past its bound of readers an instance cuts topics, and only the ones the message names.** A `Disconnect` hands on the readers it closed and the topics their sockets held. An instance that already remembers `BORGO_REALTIME_KEEP_READERS` readers - it holds the marks of the whole fleet, so it gets there first - cuts those topics for everybody in place of the mark, as the instance that closed the sockets would have, and counts it in `borgo_ws_revocations_widened_total`. Size the bound for the fleet, not for one instance.
- **A message fits a `NOTIFY`.** One is under 4,000 bytes as it is written - a name with `&` or `<` in it is counted as the six bytes JSON makes of each - and a revocation that does not fit one is sent as several. `DeliverForget` returns an error for a longer one and revokes nothing.
- **The bus is a trust boundary: whoever can write to it can revoke.** A message cuts topics and ends readers' tokens in every instance that delivers it. It shows nobody anything - what crosses is names and hashes - but somebody who can publish on the channel can make every reader of the app refetch, as often as they like. Give the channel to the instances and to nobody else: a Postgres role of their own for `NOTIFY`, a Redis ACL. Where that cannot be had - a database shared with other services - set **`BORGO_REALTIME_BUS_KEY`** to the same 32 bytes or more in every instance (`openssl rand -base64 48`): each revocation is then signed with it, and `DeliverForget` returns an error for one that is not, or that was changed on the way. Set it in all or in none, and log what `DeliverForget` returns: with the key in some instances only, the others' revocations are refused there. A signed message can be delivered again by whoever recorded it; it cuts again what it cut, and nothing else.
- **A reader closed on one instance is closed on all.** A `Disconnect` hands on the readers whose sockets it closed, and each instance that delivers the message closes the sockets it holds of those readers - the same session - to dial again and pass `CanSubscribe`, and sends back a handshake of theirs that is being judged. What it cannot hand on is a reader it found no socket of: `Disconnect` on instance A, for a member whose only socket is on B, closes nothing and says nothing, and the `Forget` beside it cuts the topic on B without closing that socket, which reads on. For a kept topic this is not optional: the socket on B must be closed too. Either the app declares a reader key and calls [`borgo.ForgetReaders`](realtime.md#when-someone-loses-access), which closes the reader's sockets on every instance, or it sends a message of its own on the bus and calls `Disconnect` in each, as before 2.0.
- **A listener that was down misses a revocation**, as it misses an event, and nothing sends it again. On that instance the reader's old token is honoured until it ends, a day at most; what it can be replayed is what that instance still keeps, so nothing older than `For`.
- **`borgo.ForgetFor` is not handed on.** It holds a function of the app's, which no bus carries: send the change on the app's bus and call `ForgetFor` in each instance, as with `Disconnect`. What it does to the sockets it closes - the revocation of their readers - is handed on like any `Disconnect`.
- **`hub.Forget()` is not handed on.** A hub is the app's own and has no bus: call it on every instance.

**Without a bus**, each instance revokes for itself and that is all: `Forget` and `Disconnect` on one instance leave the tokens another gave as they were. An app with several instances and no bus should keep only topics whose readers do not change - a public feed - or accept that a member removed through one instance and let back in within `For` can be replayed by another what was said in between. A restart of an instance ends every token it gave.

## Event streams

A `borgo.SSEHub` is a value in one process: `Publish` writes to the streams that process holds. The cure has the same shape as for topics, without a helper, because a hub is yours and so is its event: send what you would have published through the bus, and let each instance's listener call `Publish` on its own hub. A stream written by hand with `borgo.SSE` is one request on one instance and needs nothing.

## Cached pages

A page with [`revalidate`](pages-and-routing.md#cached-pages) is rendered once per instance and kept in that instance's memory, with a copy under its own `BORGO_CACHE_DIR`. `borgo.Revalidate` and `borgo.RevalidateTag` are calls into the cache of the process they run in: the handler that wrote the data drops the copy on the instance that served the write, and every other instance goes on serving its copy until its window ends.

Two ways to live with that:

- **Short windows.** With `revalidate = 30` every instance is at most thirty seconds behind, whatever was or was not invalidated. For most pages this is the whole answer.
- **Invalidate on every instance.** A page with `revalidate = "manual"` never goes stale by the clock, so a copy an invalidation did not reach is kept until the instance restarts. Carry the invalidation over the same bus as the events, on a channel of its own:

```go
// the handler that wrote the data tells every instance, this one included
func revalidateEverywhere(ctx context.Context, notify Notify, tag string) error {
	return notify(ctx, tag)
}

// each instance's listener, for the channel the tags travel on
func tagReceived(tag string) {
	if err := borgo.RevalidateTag(tag); err != nil {
		log.Printf("bus: revalidate %q: %v", tag, err)
	}
}
```

A copy is keyed to the build that rendered it, so a new build starts cold on every instance and no instance serves a page another build made.

## Limits counted in memory

The sign-in limit and every `borgo.Limit` keep their counts in the process. Behind a balancer that spreads a client's requests over N instances, each instance counts the part it saw, and the allowance a client meets is up to N times the number you wrote: ten failed sign-ins a minute is up to thirty with three instances. The same is true of a limiter of your own that counts in a map.

What an app does depends on what the limit is for. One that protects a resource of the instance — hashing, a slow handler — is right per instance, and needs nothing. For one that is a promise about a client, count it where every instance reads it: [`borgo.LimitWith`](security.md#a-count-every-instance-shares-borgolimitwith) with `limitpg`'s store keeps the count of a route in the Postgres the instances share, one row per client and window, and a client meets the limit once. Without a shared database, divide the number by the instance count and accept the imprecision, make the balancer send a client to the same instance, or use the proxy's own rate limiting, which sees every request before it is spread. The sign-in limit is shared the same way: [`Auth.LimitStore`](security.md#a-count-every-instance-shares-borgolimitwith) set to the same store has `LoginHandler` count an address's failures there, so ten a minute is ten across every instance.

## Uploads

`borgo.Uploads` writes to `Dir` and reads from `Dir`, a directory on the instance's disk. A file saved by one instance is a `404` on the next, since a key that names no file there is a `404`. `Dir` has to be storage every instance sees: a network file system or a shared volume mounted at the same path on each. The files are created `0600` in a directory created `0700`, so the instances have to run as the same user. A bucket needs neither: an `Uploads` whose `Store` is an S3-compatible bucket ([file storage](storage.md)) reads and writes the same files from every instance.

## Background jobs

A [job](jobs.md) is a row of the database every instance shares, claimed with `FOR UPDATE SKIP LOCKED` on Postgres - on SQLite, the instances are the processes of the one machine that holds the file: each instance that starts its queue takes a share, and no two take the same job. `Concurrency` is per instance. A job written by one instance is seen by the others at their next look, a second away by default; `Wake` is the writer's own. During a rolling deploy, an instance that stops gives back what it could not finish within the grace, and a new instance takes it, so a kind's `Run` should be one both builds can run, or the kind renamed when what it does changes.

## Rolling deploys

A rolling deploy is more than one instance for a few minutes, with one difference: the instances are not the same build.

- **Send requests only to an instance that is ready.** Point the balancer's health check at [`/readyz`](deploy.md#readiness-readyz): `200` once the render service answers and the app's own checks pass, `503` before, and `503` again from the moment the instance is told to stop.
- **Let an instance leave before it closes.** [`BORGO_SHUTDOWN_DELAY`](deploy.md#shutdown-and-zero-downtime-redeploys) keeps a stopping instance serving, with `/readyz` at `503`, for as long as the balancer takes to notice. Then it stops accepting, finishes what is in flight within `BORGO_SHUTDOWN_TIMEOUT`, and ends its streams; the sockets and streams it held reconnect by themselves, to whichever instance the balancer gives them.
- **A tab outlives the build it loaded.** The props a client navigation fetches name the build that made them, by its client entry. A tab running another build loads the next page whole, so new data is never rendered by old components.
- **An instance serves the files of its own build.** While two builds are in rotation, a document from one can ask the other for a chunk it does not have. For a client navigation that is one of the cases the runtime [falls back from](client-navigation.md#when-the-client-cannot-cope) with a full page load. For the scripts of a freshly loaded document there is nothing to fall back to, and that page is not interactive until it is reloaded. borgo does nothing about this. Keep the window short, or switch instead of rolling — start the whole new set, wait for `/readyz`, move the balancer in one step — or have the balancer keep a client on one instance for the length of the rollout.
- **From 1.x to 2.0 the session cookie has another name over https**, which an instance of 1.x does not know: a visitor who signs in on a new instance is signed out on an old one until the old ones are gone. [What a visitor may meet](upgrading.md#tightened-defaults-and-conventions).
- **Migrations run once, before the new instances start**: see [the database](database.md#more-than-one-instance).

## What does not need attention

The CSRF token is a cookie compared with what the request echoes, with nothing kept on the server. The key between a front and its render service is minted per boot and never leaves the pair. `/healthz`, `/readyz` and `/metrics` answer for the instance that was asked, which is what a balancer and a scraper want: scrape each instance at its own address, not through the balancer, where every scrape would be a different instance's numbers. [The visitor's country](middleware-and-authorization.md#the-visitors-country) is decided from the request alone, on whichever instance it reaches; with `BORGO_GEOIP_DB`, each instance reads its own copy of the file, so renew it on every machine — two instances a month apart answer an address that moved differently, which is all a stale file can do.
