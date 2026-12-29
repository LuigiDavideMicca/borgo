# Design note: validation written once, and a bridge that knows which build it is talking to

Status: **built**, for 2.0, option A for both halves, with the departures below (`internal/check`, `validate_tags.go`, `cmd/borgogen/rules.go`, `packages/borgo/src/rules.ts` and `rules-table.ts` for the rules; `bridge.go` and `packages/borgo/src/bridge.ts` for the boundary; documented in the typed bridge, [the rules](../typed-bridge.md#rules-written-once-check-tags) and [the two builds](../typed-bridge.md#two-builds-that-meet)). The rest of this page is the proposal as it was written on 25 December 2026; the lines it quotes are 1.7's.

The two halves are held together by `testdata/check-vectors.json`, which both read, and by `packages/borgo/test/check-fuzz.test.ts`, which makes forms and bodies up and compares the verdicts: three seconds in every run, ten minutes in the weekly one.

What was built otherwise, and why:

- **No `borgo bridge diff`.** `borgo openapi diff` came into the tree in between, with the rules this note asks for and bounds against a hostile document. `borgo openapi` now writes the tags in JSON Schema's words, and a tightened one is a break there. `--against <ref>` could not have worked: `.borgo/api-routes.json` is not in git.
- **The bridge is written into the binary by the linker, not into `api/borgo.gen.go`.** That file is committed: a line of it that changes with every shape is a merge conflict between any two branches, and one left stale would have been a mismatch of nothing. A binary `borgo build` did not make states none, and is compared with nothing.
- **A mismatch at the front waits a minute** before pages stop. Every deploy of two halves passes through one.
- **No bridge in the answer, and no code in the browser that reads it.** The bridge is in the bundle, so a build with another has a client entry of another name, and the check that pages already make sends the tab to load whole.
- **`rules` is imported from `.borgo/rules`**, as `go` is from `.borgo/go`, and the browser is sent the routes the app's sources name, not the table. One module holds them for every page: a module per route would mean rewriting the app's `rules("…")` calls at build time, to spare bytes of what is no secret.
- **The vocabulary is closed on both sides of the table**: types it cannot reach are refused by name, a multipart form among them. `shape`, for TypeScript routes, waits for those.
- **The parameters of a `//borgo:export` function** are held to their tags as a form is: what an action hands on is what a visitor typed.
- **`defineForm` has no `check` and `checkField`, and there is no counter of refused forms.** The first was a second way to say the rules in the browser, for forms whose action decides anyway; the second is the `422`s of `borgo_http_requests_total`.
- **A tagged form that reaches a plain `Bind` through a generic helper is refused by the binary alone.** borgogen reads the calls that name their type.
- **`/readyz` fails while the two halves are apart**, so a balancer that follows it takes the instance out, api included: in a rolling deploy the visitors stay on the ones that match.
- **`borgo doctor --strict`** says nothing of a `Validate()` that repeats a tag: a method's code is not something borgogen reads.

It covers rows D-6 and D-7 of the 2.0 gap list — two limits of the same thing, the typed bridge: its types say what a value *should* be, and neither checks it nor knows which build produced it. The decision asked is at the end, one question in two parts.

## What 1.x does, and why

**Validation (D-6).** "Two languages in one repository, permanently. You cannot share a validation function between the browser and the server — you write it twice, or you push it into Go and call it" (`docs/why.md:13`). What exists:

- In Go, `borgo.BindValid[T]` decodes and then asks the value's own `Validate() error` (`validate.go:61-83`); an `Invalid` it returns is written as `422 {"error", "fields"}` (`validate.go:89-94`). `Validate` is code: `borgogen` can read the struct's types and `json` tags (`cmd/borgogen/main.go:854`) but not what a method decides.
- In TypeScript, `defineForm` and `field.*` describe a form (`packages/borgo/src/forms.ts:159-276`), and its one method is `parse(request | formData)`, asynchronous, made for an action (`forms.ts:266-271`). The build removes the schema from the browser's bundle when only the action reads it (`docs/performance.md:187`). Nothing checks a value in the browser before it is sent.
- So a signup form's rules live in up to three places: the HTML attributes, the action's `defineForm`, and Go's `Validate`. `docs/why.md:61` is plain about it: "the rules are still yours to write … in Go, on the values that decode actually produced".

Why: the server is the only place a check counts, Go is the server, and a rule language shared by two runtimes is a compatibility surface — the same regular expression means two things in Go and in JavaScript.

**The boundary between builds (D-7).** "A version boundary the types cannot see: run a render service from one build against an api from another and TypeScript is perfectly happy while the wire disagrees. `borgo start` runs both halves from one build … so that boundary opens only if you assemble the pair from different builds by hand" (`docs/why.md:67`). There is a second boundary that opens at every deploy without anyone assembling anything: a browser tab loaded from build N calling the API of build N+1. For pages borgo closes it — props that name another build make the browser load the page whole (`packages/borgo/src/mount.ts:770-773`, `server.ts:884`). For `/api` calls nothing does: `.borgo/api-routes.json` carries a format `version` (`cmd/borgogen/main.go:348`) and no identity of its content, and `api()` sends none.

Why: one build, one start, one box made the first boundary theoretical. Two other proposals of 2.0 open it on purpose — [the two halves in two containers](front-http2-tls-split.md) and [`borgo reload`](reload-without-restart.md) — so this one is what makes those two safe.

## What would change for an app author

**Rules, once, in Go, for a Go route:**

```go no-check
type Signup struct {
	Email string `json:"email" check:"required,email"`
	Name  string `json:"name"  check:"required,max=80"`
	Age   int    `json:"age"   check:"min=13,max=130"`
	Plan  string `json:"plan"  check:"oneof=free pro"`
}

func signup(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.BindValid[Signup](r) // the tags, then Validate() if there is one
	if err != nil {
		borgo.BindError(w, err)             // 422 with the fields, as today
		return
	}
	// ...
}
```

**The same rules in the browser, without writing them:**

```tsx no-check
import { rules } from "@/lib/api";

const signup = rules("POST /api/signup");   // generated from the struct's tags

function onBlur(name: "email" | "name" | "age" | "plan", value: unknown) {
  setError(name, signup.checkField(name, value));   // "tooLong" | "notEmail" | … | null
}

async function onSubmit(values: Record<string, unknown>) {
  const checked = signup.check(values);             // { ok } | { ok: false, errors }
  if (!checked.ok) return setErrors(checked.errors);
  await api("POST /api/signup", { body: values });  // the server decides; a 422 fills the same errors
}
```

**For TypeScript on the server, the schema is the shared thing:**

```tsx no-check
import { defineForm, field } from "borgo-framework";

export const note = defineForm({ title: field.text({ min: 1, max: 200 }) });
// in the action:    const form = await note.parse(request);
// in the component: const error = note.checkField("title", value);   // new, synchronous
```

**The boundary, in CI and in the log:**

```
$ borgo bridge diff --against origin/main
  POST /api/signup   request  + plan (optional)            compatible
  GET  /api/tasks    response - assignee                   BREAKS tabs and render services of the previous build
  1 breaking change. A browser loaded before this deploy reads .assignee and gets undefined.
$ echo $?
1
```

```
borgo: the render service is from another build than this api (bridge 9c41… here, 2f0a… there): pages are not served until they match
```

## Options

### A (recommended): a closed rule vocabulary with one definition and two generated readers; a fingerprint of the bridge checked at boot, reported per call, and diffed at build

**Validation.**

- *One vocabulary.* `required`, `min`, `max` (characters for text, value for numbers, items for lists), `integer`, `oneof`, and the named formats `email`, `url`, `date`, `uuid`, `slug`. It is the vocabulary `field.*` already has, plus `oneof`; nothing is invented.
- *No free regular expressions.* Go's are RE2 and JavaScript's are not; even `\s` differs (ASCII in one, Unicode in the other). Each named format is defined once, as explicit character classes, in a table both sides are generated from. `field.text({ pattern })` stays what it is — a TypeScript-only check for an action — and is not offered as a tag.
- *One way to count.* A text's length is its code points, a `\r\n` counted once — the rule `forms.ts:136` already applies so that the server agrees with the browser's `maxlength`. Go counts the same.
- *Go enforces.* `BindValid` reads the `check` tags of `T` once per type, checks after decoding, and returns an `Invalid` naming each field; then `Validate()` runs, for what tags cannot say: two fields that must agree, a name already taken. A type with no tags costs one cached lookup.
- *The browser is told.* `borgogen` writes each route's rules into `.borgo/api-routes.json` (an added field; the format's rule for additions is in `docs/api-stability.md:103`) and into a generated module; `rules(route)` returns an object with `check` and `checkField`. The same module backs `shape` for [TypeScript routes](typescript-routes.md) and gives `defineForm` its two synchronous methods.
- *Errors are codes.* A tag failure is written as today's `fields` (a sentence in English) plus `codes` (`{"name": ["max", 80]}`), so a page says it in its own language with the `FormMessages` it already has.
- *Agreement is tested, not hoped for.* One file, `testdata/check-vectors.json` — rule, value, verdict, several hundred lines including U+00A0, U+2028, astral characters, `1e3`, `-0`, a date that is not a day — is run by the Go tests and by the Bun tests. A rule that the two sides judge differently fails CI on both.
- *The server stays the authority.* The browser's check is a courtesy to the person typing. Nothing in Go trusts it, and the docs say so in the paragraph that introduces `rules`.

**The boundary.**

- *A fingerprint.* `borgogen` hashes the canonical content of `.borgo/api-routes.json` — routes, request and response shapes, rules. The 12-hex-digit result, the **bridge**, is compiled into the Go binary (`api/borgo.gen.go`), written into the render build, and into the browser's bundle.
- *Front and render service must match.* The render service names its bridge in the table the front already asks it for at boot and after every restart (`/__borgo/routes`, `isr.go:62`; `isr_front.go:23-27`). On a mismatch the front serves `/api` and files, answers pages `503`, reports not-ready on `/readyz`, and logs both values once a minute. With `borgo start` on one build this never fires; with the split or a reload it is the check that makes them safe.
- *Browser and server may differ, and it is counted.* `api()` sends its bridge in a header. The front compares; on a difference it answers as usual, adds the current bridge in a response header, and counts `borgo_bridge_skew_total{route}`. The client notes it and makes the next navigation a full load — what the pages' build check already does. No call is refused: an old tab whose calls are still compatible keeps working, which is the whole point of knowing rather than guessing.
- *The boundary seen before the deploy.* `borgo bridge diff --against <ref | file>` compares two `api-routes.json` and classifies each change by the rules `docs/api-stability.md` already states for borgo's own surface: a route or a response field removed, a type changed, a request field made required, a rule tightened — breaking for the previous build; anything added and optional — compatible. Breaking changes exit non-zero. This is where "types that see the boundary" is honest: `tsc` checks one build against itself; this checks a build against the one it replaces.

**Cost.** Validation: about 300 lines of Go (tag parsing, the checks, the cache), 250 in `borgogen` (reading tags, refusing a rule on the wrong type, the generated module), 200 of TypeScript (`check`, `checkField`, `rules`, `shape`), and the vectors. The boundary: 150 lines of Go, 100 in `borgogen`, 100 in the client, 350 for `bridge diff`. Two weeks together. No dependency.

**Performance, and what stays equal.** A struct without `check` tags: one lookup in a per-type cache, then today's path; the gate is `BenchmarkRefuseNul` (`observe_bench_test.go`) and a new `BenchmarkBindValid` on an untagged struct, written first and run on 1.7 for the baseline. The browser's bundle grows only on a page that imports `rules` or calls `checkField` — the checker and that route's rules, which must stay under the 2 kB gzipped that `defineForm` costs today (`docs/performance.md:187`), checked by the build-size test. The bridge header is 30 bytes a call and one string comparison in the front. An app that uses none of the rest still sends the header: that is the one cost every app pays, and the request benchmarks of `bun run bench` are its gate.

**Security surface, and how it is closed.**

- *False confidence* is the real risk: a route believed protected because the form checks. Closed by construction — the browser's rules are generated from the server's, never the reverse, and a `Bind` (not `BindValid`) of a struct that has `check` tags is a `borgogen` error, so tags are never decoration.
- *The rules are published.* A client learns that `age` is 13 to 130. It could learn the same from the 422.
- *The checker's own cost.* Every rule is linear in the input; no backtracking expression exists in the vocabulary, and the length cap is checked before any format.
- *The bridge value* tells a visitor which build is live. The asset names already do.
- *A mismatch as a denial of service:* only the render service's own answer, over the keyed loopback link, can put the front in the mismatch state.

**Operations.** `borgo_bridge_skew_total{route}` is the new measure: after a deploy it shows how many calls still come from the previous build and when they stop — the number that says when a removed field is finally safe. `borgo_validation_refusals_total{route}` counts 422s made by tags. `borgo doctor` reports a `Validate()` that duplicates a tag only if asked (`--strict`).

**What breaks from 1.x.** Nothing: a struct without tags is checked as before, `Invalid`'s wire shape gains a key, `defineForm` gains two methods. Upgrading line: *"`check:\"…\"` tags on a struct given to `BindValid` are enforced by Go and generated for the browser as `rules(route)`; `api()` and the render service now state which build of the bridge they were built against, and `borgo bridge diff` says what a deploy breaks for the build before it."*

### B: ask the server — a route that validates without acting

A request with `X-Borgo-Check: 1` runs the route up to the end of `BindValid` and answers `204` or the `422`, never reaching the rest of the handler. This is Laravel's Precognition: "live validation for your frontend JavaScript application without having to duplicate your application's backend validation rules … it will execute all of the route's middleware and resolve the route's controller dependencies, including validating form requests - but it will not actually execute the route's controller method" (https://laravel.com/docs/12.x/precognition, read 24 December 2026).

Its strength is that it covers what no shared vocabulary can: `Validate()` itself, database lookups included. Its costs: a request per check; a handler that does anything before `BindValid` does it on a check too, so it must be opted into per route (`//borgo:route POST /api/signup check`) and refused elsewhere; and "is this email taken" becomes a question anyone can ask cheaply, so check requests must count against the route's limit. About 200 lines. It composes with A and could follow it; alone, it leaves the common case — a required field, a length — paying a round trip.

### C: adopt an ecosystem schema library on the TypeScript side

`route({ input })` and `defineForm` accept any validator that implements Standard Schema — the `~standard` property with `version`, `vendor` and `validate` (https://standardschema.dev/, read 24 December 2026) — as SvelteKit's remote functions do. Familiar to people arriving, and nothing to maintain. But it shares nothing with Go, where the rules that count are; it makes the browser's cost the library's; and a Go route's rules still exist twice. Could be allowed later inside A's `shape` without changing anything here.

### D for the boundary only: types of two builds at once

Generate `ApiRoutes` for the previous build beside the current one and type `api()`'s results as the intersection. The compiler then literally sees the boundary. It also doubles the bridge's type work on every keystroke, and its errors would be the worst `tsc` messages in borgo, in the file the gap list already flags for bad messages (D9). Not recommended; `bridge diff` gives the same fact once, at the moment it matters.

### E: stay as 1.x

Rules written per side; the boundary documented as a cost.

## What the recommended option does not do

- It does not validate responses. The browser still trusts what the server sends to have the declared shape; the fingerprint says *when* that trust is across builds, it does not check values.
- No cross-field rules, no conditional rules, no asynchronous rules in the shared vocabulary: those stay `Validate()`'s, and are seen by the browser only as the 422 (or through option B).
- No free patterns in tags.
- No rules for query parameters or path parameters in this round: bodies only.
- It does not refuse a call from an older build. Compatibility is the app's to keep; the tool reports, the counter measures.
- `bridge diff` reads shapes and rules. A handler that changes what a field *means* without changing its type is invisible to it.
- No coordination of several instances mid-deploy: during a rolling deploy two bridges are live and the counter shows it.

## Test plan

- The vectors, in both runtimes; a deliberate divergence (a rule edited on one side) must fail both suites.
- Each tag on each type it applies to; each tag on a type it does not (`max` on a bool) refused by `borgogen` with file and line.
- `BindValid` order: tags, then `Validate()`; a struct handed to `Bind` with tags is a generation error.
- The 422: `fields` unchanged for existing clients, `codes` added; `ApiError.fields()` unchanged.
- `rules(route)`: types (`checkField` takes only the struct's field names), a route without rules does not compile.
- The bundle: a page that does not import `rules` ships none of it; one that does stays under the size bar.
- Boot mismatch: front and render service from two builds — `/api` answers, pages are `503`, `/readyz` not ready, the log line; matching again clears it.
- Skew: a client with an old bridge is answered, counted, told; the next navigation is a full load.
- `bridge diff`: a table of changes, each with its expected verdict and exit code; `--json`.

## Attack list for the security round

1. Disagreement hunting: fuzz both checkers with the same inputs (the fuzz corpus of `fuzz_parsers_test.go` as seed) and fail on any verdict that differs.
2. Values the two runtimes read differently before any rule runs: `1e400`, `-0`, a number with 400 digits, lone surrogates, overlong UTF-8, a string of 1 MiB of combining marks against `max=10`.
3. A body that passes tags and reaches `Validate()` in a state its author assumed tags excluded (a `nil` pointer field, an absent optional).
4. A route whose struct gained tags but whose handler still calls `Bind` through a helper `borgogen` cannot see.
5. The bridge header: forged to match, oversized, with a newline; does anything other than the counter depend on it?
6. Forcing the mismatch state from outside; holding the front in it by answering the table slowly.
7. `codes` in the 422 echoing attacker-controlled text into a page that renders it.
8. `bridge diff` fed a hostile `api-routes.json` (a CI job comparing against a contributor's branch): size, depth, path traversal in route names.

## Size and dependencies

**Medium.** Validation should land before [TypeScript routes](typescript-routes.md), which use `shape`. The boundary check should land with or before [the split](front-http2-tls-split.md) and [`borgo reload`](reload-without-restart.md). Neither depends on the new renderer or on packages.

## The decision

Two parts. **Validation:** A (`check` tags enforced by Go and generated for the browser, a closed vocabulary), A with B (plus routes that can be asked to validate without acting), C (an ecosystem schema library on the TypeScript side only), or E (nothing)? **The boundary:** A (the fingerprint at boot and per call, and `borgo bridge diff`), D (types of two builds at once — not recommended), or E (nothing)?
