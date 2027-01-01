# The typed bridge

Your Go handlers, read by static analysis, become the TypeScript types your React pages are checked against. No OpenAPI spec to maintain, no generation step you invoke by hand, no runtime reflection. This page covers writing API routes, what `borgogen` can see, how Go types map to TypeScript, the generated client, and where the analysis honestly stops.

This is one of the five reasons borgo exists: types that are generated cannot drift from the code they describe, because nobody maintains them.

## API routes

API routes are Go files in `api/`. Annotate a handler with a route directive and it is mounted for you:

```go
//borgo:route GET /api/tasks
func ListTasks(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, TaskList{Tasks: tasks})
}
```

Prefer explicitness? `borgo.Handle("GET /api/tasks", ListTasks)` in an `init()` works identically and feeds the same types. `main.go` stays five lines: import your `api` package, call `borgo.Serve()`.

### A limit on the directive

New in 2.0. The directive takes attributes after the path, and `limit=` is the one for [rate limiting a route](security.md#rate-limiting-a-route-borgolimit):

```go
// at most five in a minute from one client address
//
//borgo:route POST /api/contact limit=5/1m
func SendContact(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusAccepted)
}
```

borgogen mounts the handler inside `borgo.Limit(5, time.Minute, nil)` - the same function a registration by hand calls - and the route **keeps its types**, which `borgo.Handle("POST /api/contact", borgo.Limit(…)(SendContact))` does not: there the handler is the result of a call, and its request and response are `unknown`.

| Attribute | Meaning |
| --- | --- |
| `limit=N/duration` | one key is answered at most `N` times in the duration, written as `time.ParseDuration` reads it: `5/1m`, `100/1h`, `3/30s`, `10/1h30m`. Past it the answer is `429` with `Retry-After` |
| `by=name` | what a request is counted under: a `func(*http.Request) string` of the `api` package. Left out, the client's address (`borgo.ByClient`); a request it returns `""` for is not counted |
| `store=name` | where the count is kept: a package-level variable of `api` that is a `borgo.LimitStore`, for [a count every instance shares](security.md#a-count-every-instance-shares-borgolimitwith). The limit's name in the store is the pattern in the letters a name takes: `POST.api.contact` |
| `cross-site` | since 1.6: [a route other sites may post to](security.md#a-route-other-sites-may-post-to) |
| `permit=Action` | the action, a variable of `api` made by `borgo.NewAction`, that the app's [permission](permissions.md) is asked about before the handler runs. The route's errors gain `401` and `403`, and its record in `api-routes.json` carries `permit` |
| `on=wildcard` | the path wildcard that holds the id, for an action made by `borgo.NewActionOn`: `on=id` for `/api/tasks/{id}` |

Attributes come in any order, each at most once: `//borgo:route POST /api/paid cross-site limit=100/1s`. The route's record in `api-routes.json` carries `limit`, its [errors](#typed-errors-what-a-route-refuses-with) gain `429` (and `503` with a store, which refuses when it fails), and [`borgo openapi`](#an-openapi-document-borgo-openapi) writes both.

A word after the path that is not one of these stops the generator before it writes anything, with the directive's file and line and how the attribute is written:

```
api/contact.go:41:1: //borgo:route "POST /api/contact": limit=5/minute: "minute" is not a positive duration as Go writes one - 30s, 1m, 1h30m - as in limit=5/1m
```

A limit that is not a constant of the route - one read from the environment, one per plan - stays code: `borgo.Limit` in [`api/middleware.go`](middleware-and-authorization.md#rate-limiting), which keeps the types too.

## It is a normal Go module

This is worth stating plainly, because the framework's own zero-dependency rule sometimes reads as a restriction on *your* code. It is not. Your `api/` package is ordinary Go: `go get` whatever you want and use it.

```bash
go get gorm.io/gorm
go get github.com/jackc/pgx/v5
go get modernc.org/sqlite
```

```go
//borgo:route GET /api/tasks/recent
func RecentTasks(w http.ResponseWriter, r *http.Request) {
	tasks := []Task{}
	if err := db.Order("created_at desc").Find(&tasks).Error; err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	borgo.JSON(w, http.StatusOK, TaskList{Tasks: tasks})
}
```

The bridge does not care where your data came from — it reads the type you hand to `borgo.JSON`, so a route backed by GORM, `database/sql`, an HTTP call to another service or a hard-coded slice all type identically. `examples/tasks` in this repository uses GORM with SQLite; the `full` template uses `database/sql` over SQLite, with the migrations [the database](database.md) describes.

What keeps its dependencies to one is the **framework**: `github.com/LuigiDavideMicca/borgo/v2` pulls in the standard library and the Go project's own `golang.org/x/image`, so the only third-party code in your binary is the code you chose. Types from a dependency reach TypeScript like any other — `time.Time` becomes a string, a type with `MarshalText` becomes a string, and one whose custom `MarshalJSON` runs where it is used maps to `unknown` until you point a [`//borgo:type` override](#type-overrides) at it, which is exactly what the GORM example does for `gorm.DeletedAt`. Whether a marshaler runs at all can depend on the value's position — see [addressability](#addressability-one-type-two-shapes).

A malformed directive fails the generator *before* it writes anything, so a typo can never leave behind a half-generated `borgo.gen.go` that keeps breaking the build after you fix it. Registering the same pattern twice, or registering after `borgo.Serve()` has snapshotted the table, panics naming the offending pattern. (Only the *malformed* pattern panic also names the registering file and line.)

## What borgogen reads

`borgogen` runs automatically on every `api/*.go` change in dev, and as part of `borgo build` and `borgo export`. It analyzes your `api` package with `go/ast` and `go/types`, and writes two files:

- `.borgo/api-types.d.ts` — a TypeScript interface per Go struct, plus a route map from pattern to request and response types
- `api/borgo.gen.go` — the mounting code for `//borgo:route` handlers

Two more appear only when the package asks for them: `.borgo/go.ts` when it holds a `//borgo:export`, and `.borgo/middleware.json`, which tells `borgo export` what `api/middleware.go` covers.

An app with no `api/` has no routes, and its `.borgo/api-types.d.ts` says so: `borgo dev`, `borgo build` and `borgo export` write the file of an api with none - an empty `ApiRoutes` - and remove a `.borgo/go.ts` and a `.borgo/middleware.json` left by an api that is gone. A file kept from a template or copied from another app, declaring routes nothing serves, does not outlive the next build.

It finds a route's **response type** from `borgo.JSON[T]` and inline `json.NewEncoder(w).Encode(v)` calls reachable from the handler — including through helper functions, both inside the `api` package and — within the bounds listed under [honest limits](#honest-limits) — across other packages of your module:

```go
func respondTask(w http.ResponseWriter, status int, task Task) {
	borgo.JSON(w, status, TaskItem{Task: task})
}

//borgo:route GET /api/tasks/{id}
func GetTask(w http.ResponseWriter, r *http.Request) {
	respondTask(w, http.StatusOK, Task{ID: 1, Title: "Buy oranges"})
}
```

The route still types as `TaskItem`. Extracting a helper is a refactoring, not a hole in your types.

A handler with more than one success shape produces a **union**, and error envelopes written with a constant status of 300 or more are deliberately excluded — the client throws an `ApiError` on any non-2xx, so those bodies never reach the caller as data:

```ts no-check
"GET /api/search": { response: Suggestions | Results };
```

The same holds for the helper every app ends up writing, `fail(w, status, message)`: a constant status is read where the helper is called, so `fail(w, http.StatusNotFound, "no such task")` keeps the refusal out of the route's type. What cannot be read is a status decided at run time - a variable, a field of an error, a parameter the helper assigns to - and there the refusal is typed as something the route answers. A helper that calls `borgo.Error`, which writes the same JSON and which the generator never reads, is out of the type whatever its status is:

```go
type Refusal struct {
	Error string `json:"error"`
}

func fail(w http.ResponseWriter, status int, message string) {
	borgo.Error(w, status, Refusal{Error: message})
}
```

## Typed request bodies

Decode with `borgo.Bind[T](r)` and the route's request is typed too, so the client *requires* a body of that type:

```go
type TaskCreate struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

//borgo:route POST /api/tasks
func CreateTask(w http.ResponseWriter, r *http.Request) {
	body, err := borgo.Bind[TaskCreate](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusCreated, TaskItem{Task: Task{Title: body.Title}})
}
```

The generated entry now carries both directions, and a body of the wrong shape fails `tsc`:

```ts no-check
"POST /api/tasks": { response: TaskItem; request: TaskCreate$Request };
```

The request side is not `TaskCreate`. It is a second declaration, `TaskCreate$Request`, because a struct is read by `encoding/json` more leniently than it is written — see [the request side](#the-request-side-what-the-decoder-accepts). In short: every property is optional and admits `null`, so `body: {}` compiles, and it compiles because the server accepts it.

`Bind` reads at most 1 MB, so a route expecting a small payload cannot be fed gigabytes; `borgo.BindMax[T](r, 8<<20)` raises the cap where a route legitimately needs it (`limit <= 0` disables it), and borgogen types it identically. `borgo.BindError(w, err)` answers with the right status as JSON — `413` past the limit, `415` for a missing or non-JSON `Content-Type`, `400` for malformed JSON — and the proxy relays those verbatim, so the browser sees the API's answer rather than a wrapped error page.

### A form that is wrong: BindValid and Invalid

A body that decodes is not yet a body the app accepts, and every app with more than a few forms ends up inventing its own answer for "this field is wrong", which the page reading it then has to know. `borgo.BindValid` is `Bind` that asks the form itself: after decoding, a type with a `Validate() error` method is asked, and what it returns is the error. `borgo.Invalid` is the error to return — a map from field to what is wrong with it:

```go
type Invite struct {
	Email string `json:"email"`
	Seats int    `json:"seats"`
}

func (f Invite) Validate() error {
	bad := borgo.Invalid{}
	if f.Email == "" {
		bad["email"] = "an address is needed"
	}
	if f.Seats < 1 || f.Seats > 50 {
		bad["seats"] = "between 1 and 50"
	}
	return bad.OrNil()
}

type Invited struct {
	Seats int `json:"seats"`
}

//borgo:route POST /api/invites
func CreateInvite(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.BindValid[Invite](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusCreated, Invited{Seats: form.Seats})
}
```

`BindError` writes an `Invalid` as `422` with one shape, whatever the form:

```json
{ "error": "some fields are not acceptable", "fields": { "email": "an address is needed", "seats": "between 1 and 50" } }
```

On the other side `ApiError.fields()` reads it back: the `fields` of that body as `Record<string, string>`, and an empty object for any other refusal — a `401`, a `500`, a body that is not JSON — so a form reads `error.fields().email` without first asking what kind of error it holds:

```tsx
import { ApiError, type ActionContext } from "borgo-framework";

export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  try {
    await api("POST /api/tasks", { body: { title: String(form.get("title") ?? "") } });
  } catch (error) {
    // { title: "..." } after a 422 written for a borgo.Invalid, {} otherwise
    if (error instanceof ApiError && error.status === 422) return { fields: error.fields() };
    throw error;
  }
  return { fields: {} };
}
```

- **Return `bad.OrNil()`, not `bad`.** An empty `Invalid` returned as an `error` is not `nil`, and would refuse a form with nothing wrong in it.
- **The field names are yours.** Use the JSON names, which are the ones the page knows; nothing checks them against the struct.
- **`Validate` may be on the value or on its pointer**, and for a type without one `BindValid` is `Bind`.
- **Other errors keep their meaning.** A `borgo.Refuse(status, body)` returned from `Validate` is answered with that status and body; any other error is a `400` carrying its message, as a decode error is.
- **The types are `Bind`'s.** borgogen reads `BindValid[T]` as it reads `Bind[T]`: the route's request is `Invite$Request`, every property optional, because that is what the decoder accepts. What `Validate` then refuses is a runtime answer, not a type.
- **`borgo.Signup` answers in the same shape.** A signup form whose `Validate` returns an `Invalid` is answered `422` with its fields, before the password is hashed.

### Rules written once: check tags

New in 2.0. What a field must be is written beside it, in a `check` tag; `borgo.BindValid` enforces the tags, and borgogen writes the same rules for the page that sends the form. **The browser's check is a courtesy to the person typing, and the server decides**: Go judges every request by the same tags, whatever the page asked or did not ask.

```go
type Line struct {
	Name string `json:"name" check:"required,max=80"`
}

type SignUp struct {
	Email string  `json:"email" check:"required,email"`
	Age   int     `json:"age"   check:"min=13,max=130"`
	Plan  string  `json:"plan"  check:"required,oneof=free pro"`
	Site  *string `json:"site"  check:"url"`
	Lines []Line  `json:"lines" check:"max=20"`
}

type Welcome struct {
	Email string `json:"email"`
}

//borgo:route POST /api/signup
func SignUpHere(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.BindValid[SignUp](r) // the tags, then Validate() if there is one
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusCreated, Welcome{Email: form.Email})
}
```

```tsx no-check
import { api, ApiError, formMessage, type RuleRefusal } from "borgo-framework";
import { rules } from "@/.borgo/rules"; // written by borgogen, beside go.ts

const signup = rules("POST /api/signup"); // a route without tags does not compile

// one field as it is typed: ["tooLong", 80], ["notEmail"], or null
const wrong = signup.checkField("email", email);

async function send(form: { email: string; age: number; plan: string }) {
  const checked = signup.check(form); // the whole body, as it is about to be sent
  if (!checked.ok) return show(checked.errors);
  try {
    await api("POST /api/signup", { body: form });
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) return show(error.codes()); // the same shape
    throw error;
  }
}
const show = (codes: Record<string, RuleRefusal | undefined>) => {
  for (const [name, refusal] of Object.entries(codes)) say(name, formMessage(refusal!));
};
```

| Rule | On | Means |
| --- | --- | --- |
| `required` | text, a list, any pointer | there is a value: not `""`, not `[]`, not `null` or absent |
| `min=`, `max=` | text | its length in characters, not bytes; a line break of a textarea is one |
| | a number | its value |
| | a list | how many it holds |
| `integer` | `float64` | a whole number JavaScript holds exactly |
| `oneof=free pro` | text, with `required` or without | one of the words, a space between them |
| `email`, `url`, `date`, `uuid`, `slug` | text | the format; `url` is `http` or `https`, `date` is `YYYY-MM-DD` and a day of the calendar. Each brings a `max` unless you write one: 254, 2048, 10, 36, 255 |

- **An empty text is a field not filled in**, and only `required` refuses it: `check:"email"` takes `""` or an address.
- **A number is always checked, and one that was not sent is `0`**, as `encoding/json` leaves it: `min=13` refuses a body without `age`. To tell an absent number from a `0`, use a pointer: `Age *int` with `check:"min=13"` takes a body without one, and `check:"required,min=13"` does not.
- **What the tags reach**: `string`, every integer type, `float64`, `bool`, pointers to them, slices of them, structs by value or by pointer, slices of structs, a struct embedded by value, a generic struct as it is instantiated. A field inside another is named by its way there, `address.city` and `lines[0].name`.
- **What they do not reach is refused by name, never skipped** ([`BORGO_E7015`](errors.md#borgo_e7015)): a tag in or on a map, an array, a list of lists, `[]byte`, `float32`, an interface, a type that reads its own JSON (`time.Time`, `json.Number`, one with `UnmarshalJSON`), a recursive struct, a struct embedded by pointer, a field left out of the JSON. So is a field of such a struct that `encoding/json` reads differently from one version to the next: the option `embed`, a name in the `json` tag with a character other than letters, digits and plain punctuation. So are a rule that does not exist, one on a type it means nothing on, and a value that is not one. Say those in `Validate()`.
- **A tag nobody enforces is an error too** ([`BORGO_E7016`](errors.md#borgo_e7016)): borgogen ends with the file and the line when a struct with `check` tags reaches `borgo.Bind`, `BindMax`, `BindMultipart` or `BindMultipartMax`, in the api package or in the packages of the module it reads. That is the early word; the binary refuses every such call, `500` and a line in the log, and is alone in it where the type gets there through a generic helper or in a package borgogen does not read. What neither sees is a body you decode yourself: `json.NewDecoder(r.Body).Decode(&form)` knows no tags.
- **`Validate()` runs after the tags**, on a value they accepted, and is for what they cannot say: two fields that must agree, a name already taken. What the tags let through may still be `nil`: a pointer without `required`, an element of a `[]*T`.
- **A refusal** is the `422` of an `Invalid`, with an English sentence per field, and `codes` beside it: `{"codes": {"name": ["tooLong", 80]}, "error": "…", "fields": {"name": "Use at most 80 characters."}}`. Neither repeats anything that was sent. `error.codes()` reads them, and `formMessage(refusal, messages)` says one in your words: `messages` is what [`defineForm`](pages-and-routing.md#typed-form-input) takes. At most 100 fields are named.
- **What the browser's half does not know**: a field with no tag at all, whose type is TypeScript's to hold; a key in another case, or written twice, which `encoding/json` takes; and `Validate()`. It is stricter than Go on a value the types already refuse: a `Date` where a text goes, an `undefined` inside a list. A route that binds more than one form, or one through a type parameter, has its tags enforced and no `rules()`, and borgogen [says so](#honest-limits).
- **What a page pays.** Nothing if it does not import `rules`. A page that does is sent the checker and the rules of the routes the app's own sources name as a plain string beside the word `rules` - 1.7 kB gzipped with a form of twelve fields - and no other route's: a route name put together at run time throws in the browser, and the message says why. Those rules are one module, which every page that imports `rules` loads whole: the sign-up page is sent the rules an admin's page names too, and those a file of the server alone names. **Rules are not secrets.** A limit or a list of words that a visitor must not read does not belong in a tag; say it in `Validate()`.
- **`borgo.Signup`** enforces the tags of its form as `BindValid` does, and so does [an export](middleware-and-authorization.md#calling-go-borgoexport) with the parameters an action or a middleware hands it: the call throws a `GoError` with `status` 422, and its `fields` and `codes` are a form's. A tagged parameter that is a pointer is a form too: `null` for it is refused with 400, as `BindValid` refuses a body that is `null`.

## How Go types become TypeScript

Fields follow `encoding/json` semantics, because that is what will actually be on the wire. This table is the **response** side — what `json.Marshal` writes. A request body is read by a different, more lenient set of rules, and gets its own declaration; that is the [next section](#the-request-side-what-the-decoder-accepts).

| Go | TypeScript | Note |
| --- | --- | --- |
| `string`, `int`, `float64`, `bool` | `string`, `number`, `boolean` | |
| `*T` | `T \| null` | |
| `[]T` | `Array<T> \| null` | a **nil** slice marshals to `null`, never `[]` — see below |
| `[N]T` | `Array<T>` | a fixed-size array is always there, so it is never null |
| `[]byte` | `string \| null` | Go marshals it as base64; nil is `null` |
| `map[string]T` | `Record<string, T> \| null` | numeric keys too — Go writes them as strings; a nil map is `null` |
| `time.Time` | `string` | RFC 3339 |
| `json.RawMessage` | `unknown` | |
| a type with a value-receiver `MarshalText` | `string` | |
| a type with a value-receiver `MarshalJSON` | `unknown` | override it with `//borgo:type` |
| a type whose marshaler has a **pointer receiver** | depends on where the value sits | see [addressability](#addressability-one-type-two-shapes) below |
| `json:"name,omitempty"` | `name?: T` | strings, numbers, bools, slices, maps, pointers — not structs, which Go always writes |
| `json:"name,omitzero"` | `name?: T` | Go 1.24+ |
| `json:"-"` | omitted | but `json:"-,"` means a field literally named `-` |
| `json:",string"` | `string` | numbers and bools quoted on the wire |

Embedded structs are flattened using the standard library's own depth rules: a field on the outer struct shadows a promoted one at greater depth, and two promoted fields tied at the same depth cancel out, exactly as `encoding/json` drops them. Fields promoted from an *unexported* embedded type are included, because they are marshalled. Two same-named structs in different packages get distinct interfaces, prefixed by package. Recursive types terminate. A JSON tag that is not a valid TypeScript identifier is emitted quoted, so `json:"user-name"` cannot break your typecheck.

### Addressability: one type, two shapes

`encoding/json` calls a marshaler declared on a **pointer receiver** only where it can take the value's address. So a type carrying one does not have *a* JSON shape — it has two, and which one you get depends on the position the value sits in, not on the type. borgogen models this exactly rather than picking a winner.

The rules it follows, which are `reflect.Value.CanAddr`'s:

| Position | Addressable? |
| --- | --- |
| `json.Marshal`'s own argument — the root of a response | no |
| a slice element, anything behind a pointer | **yes**, always |
| a struct field, an array element, a value-embedded struct | inherits from whatever holds it |
| a map value, a map key, anything behind an interface | no, ever |
| a field promoted through an **embedded pointer** | **yes** — reaching it dereferences, so it is addressable even inside a map value |

The case worth seeing, because it is the one that surprises:

```go
type PM struct {
	X int `json:"x"`
}

func (p *PM) MarshalJSON() ([]byte, error) { return []byte(`"pm"`), nil }

type Outer struct {
	P PM `json:"p"`
}
```

`Outer` never mentions a pointer, and yet:

```
Outer{}                    ->  {"p":{"x":0}}
[]Outer{{}}                ->  [{"p":"pm"}]
map[string]Outer{"k": {}}  ->  {"k":{"p":{"x":0}}}
```

Same type, three positions, two different JSON shapes — the slice element is addressable, so `PM`'s marshaler runs there and nowhere else. A map value behaves like the root, not like the slice.

Where the shape genuinely depends on position, borgogen emits a second interface beside the first and each reference site picks the right one:

```ts no-check
export interface Outer {
  p: PM;
}

// Outer as encoding/json writes it where the value is addressable
export interface Outer$Addressable {
  p: unknown;
}
```

`$` cannot appear in a Go identifier, so the variant name can never collide with a type of yours — the same is true of the `$Request` suffix below. A type whose two renderings are identical — the overwhelming majority — gets one interface as before.

This also means the two positions can run *different methods*. A type with `MarshalJSON` on the pointer receiver and `MarshalText` on the value one is `unknown` where it is addressable and `string` where it is not, because that is the order `encoding/json` resolves them in. Give a marshaler a value receiver and all of this collapses: one shape, one interface, everywhere.

### Uploads: borgo.BindMultipart

A body with a file in it is not JSON, and `borgo.BindMultipart[T](r)` is `Bind` for it: a `multipart/form-data` body decoded into a struct, text parts into string, bool, integer, float and `[]string` fields by their json name, files into `borgo.File`, `*borgo.File` or `[]borgo.File`. The route's request is typed like any other, with the files as `Blob` — which a `File` from an `<input type="file">` or a `FormData` is — and the generated entry carries `multipart: true`, which lets the body be a `FormData` of your own too:

```go
type AttachmentForm struct {
	Note string     `json:"note"`
	File borgo.File `json:"file"`
}

// gitignored in development, /data/uploads in a container - see below
var uploads = &borgo.Uploads{Dir: "uploads"}

//borgo:route POST /api/attachments
func UploadAttachment(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.BindMultipart[AttachmentForm](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	stored, err := uploads.Save(form.File)
	if errors.Is(err, borgo.ErrNoUpload) {
		http.Error(w, "a file is required", http.StatusBadRequest)
		return
	}
	if err != nil {
		log.Printf("storing an upload: %v", err)
		http.Error(w, "storage failed", http.StatusInternalServerError)
		return
	}
	// keep stored beside who owns it - see "Storing and serving" below
	borgo.JSON(w, http.StatusCreated, stored)
}
```

```ts no-check
"POST /api/attachments": { response: Stored; request: AttachmentForm$Request; multipart: true };

// in an action: the File from the posted form goes as it is
await api("POST /api/attachments", { body: { note, file } });
```

The wire is decided by the value, since the route's type is gone at runtime: a body holding a file goes as a `FormData` the client builds — a `Blob` appended as a file, an array as repeated parts, a string, number or boolean as its text, and anything else (a nested object, a `Date`) refused by name — and a body holding none goes as JSON, which `BindMultipart` reads too, with every `File` left zero. So a form whose file is optional works whether or not the user picked one, and a file never arrives any way but as a part. A JSON route refuses a `FormData` at `tsc`, and a multipart route refuses a string where a file belongs.

The fields a form can fill are string, bool, the integers, the floats, `[]string` for a repeated part, and `File`, `*File`, `[]File`, named as `encoding/json` names them — the json tag, or the Go name; an untagged embedded struct or pointer to one gives up its fields — and matched exactly, as the typed client sends them. The first of a repeated part fills a scalar; a number outside its field's width is refused. A field of any other type, an embedded `File`, or two fields answering one name is the app's mistake, not the client's: `BindMultipart` refuses every request to that form and `BindError` answers 500, with the field named in the log and nothing about your types in the response.

The body is read at most 32 MiB (`BindMultipartMax` changes that, and `BORGO_MAX_BODY` on the public port is the same number by default). A reverse proxy has a limit of its own: the Caddy and nginx configs `borgo deploy init` writes cap a body at 1 MiB, so raise that line for an upload route, or uploads that worked in development meet a 413 in production. The parser has two limits of its own, and both are a 413 like the cap: at most 1000 parts, and text parts held in memory up to about 18 MiB in total. Files past 8 MiB are spilled to temporary files the server removes when the handler returns, so copy what must outlive the request. 415 is any other content type, 400 a part that does not parse as its field, 500 a file the server could not spill to its temporary directory (the path goes to the log, not to the client). A `borgo.File` in a type read with `Bind` or `BindMax` fails the generator: the client would send it as multipart to a route that only reads JSON.

`Name` and `ContentType` on a `borgo.File` are what the client said, nothing more. Storing the file is the next section's.

### Storing and serving: borgo.Uploads

An upload is the same few decisions in every app, and getting any one of them wrong is a vulnerability: what the bytes really are, the name they live under, where that is, and the headers a download goes out with. `borgo.Uploads` makes them; who may download what stays yours, because only the app knows who owns a file.

- **`Save(file)`** sniffs the first 512 bytes (`http.DetectContentType`) and stores the file under a random 32-character key, never the name the client sent. With `Types` set (media types, case and parameters ignored), a file that sniffs as anything else is refused with `ErrUploadType` and nothing is written. List what sniffing can report: an SVG sniffs as `text/xml` or `text/plain`, JSON and CSV as `text/plain`, a `.docx` as `application/zip`, and an entry sniffing never reports - `image/svg+xml`, `image/avif` - matches no file at all; the first upload logs each such entry once. A field left empty is `ErrNoUpload`, and a write that fails halfway leaves nothing behind. The `Stored` it returns holds the key, the sniffed type, the size and the client's name with any path, control and invisible format characters removed, for showing back. Keep it beside the file's owner.
- **`SaveReader(name, r, max)`** is `Save` for bytes no form carried — a picture the server fetched from somewhere, an export it wrote — so they are sniffed, keyed and served like every other file instead of taking a second road through your own code. It takes at most `max` bytes and answers `ErrUploadTooLarge` for one more: a form's file was already bounded by `BindMultipart`, a reader is bounded by nothing.
- **`Serve(w, r, stored)`** answers with the file once your handler has decided this request may have it. It goes out as the sniffed type with `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-cache` so no shared cache holds a file authorized per request and a browser revalidates it by `Last-Modified`, and a `Content-Security-Policy` sandbox in case it is opened as a page. PNG, JPEG, GIF and WebP are `inline`; everything else, HTML and SVG among it, downloads as an attachment under its cleaned name. Ranges and conditional requests work. A key that is not one `Save` makes, names no file, or names a link rather than a file, is a 404.
- **`ServePreview(w, r, stored)`** is `Serve` for a file the page wants to show, not hand over. A PDF goes out `inline`, and in place of the sandbox — a browser's own viewer does not open inside one — it carries `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`: a page from the same origin may frame it, and nobody else's may. Every other type is served exactly as `Serve` serves it, so calling it for every file a room holds widens nothing but the PDF. The page that frames it needs no change to the default policy, since `default-src 'self'` covers an `<iframe>` of the app's own address; an `<object>` or an `<embed>` stays refused by `object-src 'none'`.
- **`Remove(key)`** deletes the file; one already gone is not an error.

From 1.4 the files can live in a bucket: set `Store` to a [`storage.Store`](storage.md) and every operation above goes through it, unchanged. `Receive` reads a form as it streams, and `SignedURL` hands out an address that expires.

```go
type Attachment struct {
	OwnerID uint
	borgo.Stored
}

func findAttachment(owner uint, key string) (Attachment, bool) {
	// your database: the row whose key and owner both match
	return Attachment{}, false
}

func DownloadAttachment(w http.ResponseWriter, r *http.Request) {
	user, ok := borgo.GetSession[struct{ ID uint }](r)
	// a zero id is no owner: a session from before the id was stored would
	// share it with every other such session
	if !ok || user.ID == 0 {
		http.Error(w, "unauthenticated", http.StatusUnauthorized)
		return
	}
	a, ok := findAttachment(user.ID, r.PathValue("key"))
	if !ok {
		// someone else's file is a 404 too: a 403 would confirm the key
		http.NotFound(w, r)
		return
	}
	uploads.Serve(w, r, a.Stored)
}
```

Where `Dir` lives matters twice. In development, a directory inside the app must be in `.gitignore`, which the dev watcher honours; otherwise every upload rebuilds the app. In a container, the scaffolded Dockerfile creates `/data/uploads` owned by the app's user, so `Dir: "/data/uploads"` on a volume mounted at `/data`, or at `/data/uploads` itself, is writable. A volume mounted at a path the image does not have is created root-owned, and `Save` says so when it cannot write. `examples/tasks` has the whole story in `api/attachments.go` and `pages/attach.tsx`: upload, owner-only download, and the oldest files pruned past twenty per user.

## The request side: what the decoder accepts

A struct handed to `borgo.Bind[T]` is rendered a second time, under `<Name>$Request`, as `encoding/json` *reads* it rather than as it writes it. The two are not mirror images, and the difference was measured one field per kind against the decoder rather than read off its documentation:

- a field the decoder **never receives** is not an error — it keeps its zero value;
- a field that arrives as **`null`** is not an error either, for any kind: pointer or not, container, converter, `,string` field, `omitempty` field alike — the value is left untouched, which on a fresh `Bind` is again the zero;
- a field of the **wrong type** *is* an error (`UnmarshalTypeError`), for every kind except `any` and a custom `UnmarshalJSON`.

So on the inbound side every property becomes optional and admits `null`, and the third rule is what keeps that exact rather than a shrug: `title?: string | null` is precisely the set of values the server takes for a `string` field, not a wider one.

```go
type TaskPatch struct {
	Title string   `json:"title"`
	Tags  []string `json:"tags,omitempty"`
	Due   *string  `json:"due"`
}
```

```ts no-check
// TaskPatch as encoding/json writes it
export interface TaskPatch {
  title: string;
  tags?: Array<string> | null;
  due: string | null;
}

// TaskPatch as encoding/json reads it, which is not
// the response it writes: a field the decoder never receives is not an
// error, and neither is one that arrives null, so every property below
// is optional and admits null whatever its Go type is.
export interface TaskPatch$Request {
  title?: string | null;
  tags?: Array<string> | null;
  due?: string | null;
}
```

A few consequences worth knowing:

- **`omitempty` and `omitzero` change nothing here.** They are write directives. Reading them as "this is the optional one" reads the wrong direction — the fields without them are no less optional to the decoder.
- **A nested struct is lenient too**, because the same decoder reads it: a field of type `Inner` is `Inner$Request | null` in a request.
- **A fixed-size array is `Array<T> | null`** coming in, not a tuple: `encoding/json` takes what it is given and pads or drops the rest, so `[2]string` accepts `["only"]` and `["a","b","c"]`.
- **`,string` is enforced coming in**: the field wants the quoted form and refuses the bare number, which is why it is typed `string` both ways.
- **A type is rendered once where the two readings coincide** — a named scalar (`type Money int`), a slice or a map of one. Only a struct with a field on the wire gets the second declaration, and it gets it whether or not some route also answers with it, so the name is not an accident of route order. (A struct whose every field is already optional and nullable going out gets a `$Request` twin of identical text; answering "differs" where nothing does costs one duplicate declaration, and answering "does not" where something does would hand a request body the response's shape, which is the bug this direction exists to fix.)
- **A `json:"-"` field and an unexported one are not in the request type**, because the decoder never fills them.

### Where the request type cannot be exact

Some things about a body cannot be said in TypeScript, and a type that pretended otherwise would be worse than one that says where it stops. Each divergence below is pinned by a test (`TestWhereTheRequestTypeCannotBeExact` in `cmd/borgogen`) that fails the day it stops diverging, so the list is measured, not remembered. The type is **wider** than the server in these cases — the body compiles, and the server answers `400`:

- **One numeric type.** TypeScript cannot say integer or width, so `{"count": 1.5}` and `{"count": 1e300}` typecheck against an `int` field and the decoder refuses them.
- **A string is a string.** RFC 3339 for `time.Time`, base64 for `[]byte`, and the quoted number of a `,string` field are sub-languages a type cannot spell: `"nope"`, `"!!!"` and `"x"` all compile and all fail to bind.

And **narrower** than the server in these, deliberately — nothing the server would do anything with is lost:

- **A top-level `null` body.** The decoder accepts it and leaves the zero value; the type does not. `null` and `{}` produce the identical value, so no server state is unreachable through the type.
- **A key the Go type does not declare.** The decoder ignores it; `tsc` refuses it, twice over — as an excess property on a fresh literal, and, since every property is optional, as a weak-type mismatch. That includes a `json:"-"` field addressed by its Go name.
- **`json.Number` also accepts a numeric string.** `{"amount": "7"}` binds, and the type says `number`. Widening to `number | string` would admit every string the server refuses; the template literal `` `${number}` `` looks exact and is not, because TypeScript's numeric-string grammar is its own, not JSON's — `" 7"`, `"7 "`, `"+7"`, `".5"`, `"7."`, `"0x10"`, `"0b11"`, `"0o7"` and `"07"` all typecheck as `` `${number}` `` and `encoding/json` refuses every one (`TestNumericStringIsNotJSONNumber`). So it stays `number`, and a caller that really wants to send `"7"` knows it is stepping outside the type.

## Type overrides

A type borgogen cannot see through — one whose custom `MarshalJSON` runs in the position it is used — maps to `unknown`. Override the mapping for any named type with a directive anywhere in the `api` package:

```go
//borgo:type gorm.io/gorm.DeletedAt string | null
```

## The nil slice trap

One place where Go's own JSON semantics can surprise you, and where the generated types now say so out loud:

```go no-check
var tasks []Task            // nil, not empty
db.Find(&tasks)             // still nil if there are no rows
borgo.JSON(w, 200, TaskList{Tasks: tasks})
```

A **nil** slice, map or `[]byte` marshals to `null`, not `[]` — and there is no tag, no receiver and no analysis that tells the generator which of your handlers has arranged for it not to be nil. So the bridge types the wire: `Array<Task> | null`. The alternative is a type that is right about intent and wrong about bytes, which fails at `tasks.map(...)` in the browser, at runtime, in production — the one place TypeScript was supposed to help. A fixed-size array (`[N]T`) is exempt: it is always there.

You have two ways to deal with the null, and they are both fine.

**Handle it on the client**, which is what the type is asking for:

```tsx no-check
const tasks = data.tasks ?? [];
```

**Or make it impossible in Go**, which is one line and worth the habit in any handler returning a collection:

```go no-check
tasks := []Task{}           // empty, marshals to []
```

Note that the second one does not change the generated type — borgogen reads the struct, not the handler — so the `?? []` stays. What it buys you is that the null never reaches a client you did not write.

## The generated client

`api` is a client typed by the map above. The route pattern is the key, path params come from the pattern itself, and the response type follows. It is the same client everywhere; what differs is where you get it:

| Where | How |
| --- | --- |
| a component of a [server page](pages-and-routing.md#server-pages) | `const api = useApi()`, on its first line: [reads only](#in-a-server-component) |
| a `loader`, an `action`, a `guard` | `api` is in what it is called with: [below](#in-a-loader-or-an-action) |
| a `"use client"` component, a page that hydrates | `import { api } from "borgo-framework"`: [from the browser](#from-the-browser) |

### In a server component

New in 2.0. A component of a [server page](pages-and-routing.md#server-pages), one that exports `hydrate = false`, runs on the server alone, and can ask for what it draws where it draws it. `useApi()` gives it the client the page's loader has:

```tsx
// pages/tasks/[id].tsx
import { useApi, type LoaderContext } from "borgo-framework";

export const hydrate = false;

// a page is given what its loader returns, and nothing else
export const loader = ({ params }: LoaderContext) => ({ id: params.id });

async function Task({ id }: { id: string }) {
  const api = useApi();
  const { task } = await api("GET /api/tasks/{id}", { params: { id } });
  return <h1>{task.title}</h1>;
}

export default function Page({ id }: { id: string }) {
  return <Task id={id} />;
}
```

It is that client itself, not one like it: the visitor's session, the tenant and the site, the retries, and the cookies your api set while the loader ran. On the copy of a page that [`revalidate`](performance.md#cached-pages-incremental-regeneration) keeps for everybody it asks as nobody, as a loader does there. In a [kept component](kept-components.md) it is the client that component is given, and what it reads without declaring it is found.

- **Call it at the top of the component, before the first `await`**, as any hook, and keep what it returns. After an `await`, nobody can say for certain whose page goes on: a query of a library may be settled by another visitor's request. So it throws there. What it returned before is that visitor's wherever it is called. The imported `api` has no such moment, which is why it goes on throwing on the server.
- **Never call `useApi()` in a callback.** In `batch.then(() => useApi())` the function is run by whoever settles the batch. If that is a component of another visitor's page, while it is being drawn, `useApi()` gives the client of *that* visitor, and borgo cannot tell: React sees a hook of that component. Call it first and use it in the callback: `const api = useApi()`, then `batch.then(() => api(...))`, which is right whoever runs it. `borgo build`, `borgo dev` and `borgo check` refuse a `useApi()` written in a function that is handed to a call, and one that comes after an `await`, with the file and the line. They do not see one that a function of another file calls.
- **It reads**: `GET` and `HEAD`. A page may be drawn more than once, so anything else is refused, by the types and when it runs. Write in an action or a loader.
- **The route is written in the code, never made of what a visitor sends**: `api("GET /api/tasks/{id}", { params: { id } })` and not `` `GET /api/tasks/${id}` ``. A param is escaped. A path that does not begin with exactly one `/`, such as `@host/x` or `//host/x`, or that has a `.` or `..` for a segment, is refused, by every `api` there is, and nothing is sent.
- **Asked twice in a page, it is two calls.** Wrap the question in [`cache()`](client-navigation.md#server-pages) to make it one, and give it the client, as below. Every component of a page is given the same client, so it is the same question. `cache()` works where [Intarsio](intarsio.md) draws the page, and calls through elsewhere: with `react-dom`, and on the first pages after a start, while Intarsio is being loaded. `use(api(...))` in a component that is not `async` is two calls by itself: the component is drawn again when the answer is there, and asks again. Write `await api(...)` in an `async` one, or put the question in `cache()`.
- **It is for its page, and ends with it.** Once the page has been drawn, or its visitor has left, it refuses ([`BORGO_E4217`](errors.md#borgo_e4217)). While the page is still being drawn it answers as that page's visitor to whoever calls it, as the `api` of a loader does. So do not put it in a variable of a module, where the request of another visitor could find it. If a page with `revalidate` asks with one that was left there, the log says so, and that copy is not kept for everybody. There is one case it cannot see: `called(() => theirs(...))`, where the question itself is run by the request of the visitor whose client it is. The copy then says what that visitor was told, to everybody, until it is drawn again.
- **Not where the browser draws too**: a page that hydrates, a client component, an island. It throws there, on the server and in the browser. A server component given to a client component as its child may ask.
- **What it draws, a client component cannot read.** `useApi()` is a hook, and what a component with a hook drew is handed to a client component [as one closed piece](client-navigation.md#server-children-in-detail). A client component that only shows its children is not concerned. One that looks into them - a search that filters rows, tabs that look for their tabs - finds one child and not ten. Ask in the component around it, and write the rows between its tags:

  ```tsx no-check
  async function Members() {
    const api = useApi();
    const { team } = await api("GET /api/team");
    return <Search><ul>{(team ?? []).map((one) => <li key={one.id}>{one.name}</li>)}</ul></Search>;
  }
  ```
- **A page that asks is not exported** by [`borgo export`](deploy.md#static-export) unless it says `prerender = true`: a file cannot hold what is each visitor's.
- **A cookie your api sets reaches the browser**, unless the component stands under `<Suspense>` and the headers have left: then [the log says it](errors.md#borgo_e4218).

```tsx
import { useApi, type ApiReader } from "borgo-framework";
import { cache } from "borgo-framework/cache";

const loadTask = cache((api: ApiReader, id: string) => api("GET /api/tasks/{id}", { params: { id } }));

export async function Title({ id }: { id: string }) {
  const { task } = await loadTask(useApi(), id);
  return <h1>{task.title}</h1>;
}

export async function Crumb({ id }: { id: string }) {
  const { task } = await loadTask(useApi(), id);
  return <nav>Tasks / {task.title}</nav>;
}
```

An error it throws is an `ApiError` as in a loader: let it go, and the page ends in the error page, or in the nearest `<Suspense>`. That holds for a `404` of the api too: the visitor gets a 500, not the 404 page, which only a loader can answer with. What a page cannot be drawn without, and what decides who may see it, still belongs in the `loader` and the `guard`, which run before the first byte.

### In a loader or an action

An action writes. It is the other half of a page whose components read:

```tsx
import { redirect, type ActionContext } from "borgo-framework";

export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  await api("POST /api/tasks", { body: { title: String(form.get("title") ?? "") } });
  return redirect("/");
}
```

A loader is given the same `api`, for [what a page has to know before it is drawn](pages-and-routing.md#loaders): `await api("GET /api/tasks/{id}", { params: { id: params.id } })`.

### What a call takes, and what it throws

Options are `params`, `query`, `body`, `headers` and `timeout` (milliseconds; off by default, because a hard default would break streaming and long-polling callers). A redirect is not followed - it is the api's answer, and following it would carry the request's headers to wherever it points - so a `3xx` throws like any other non-2xx. A path param of `.` or `..` throws before anything is sent; `{name...}` takes a value with slashes and keeps them, and `{$}` takes none. Non-2xx responses throw `ApiError`, which carries `.status` and a size-capped `.body`:

```tsx
import { ApiError, redirect, type LoaderContext } from "borgo-framework";

export async function loader({ api }: LoaderContext) {
  try {
    return { me: await api("GET /api/me") };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return redirect("/login");
    throw error;
  }
}
```

What the api wrote with a refusal is on the error. `error.body` is the response's text — its first 2 kB — and not an object: `error.body as { field?: string }` compiles and reads `undefined` from every field, which is how a form ends up showing its own vague sentence where the api had named the input. `error.json()` is the parsed body, or `undefined` when it is not JSON at all:

```tsx
import { ApiError, redirect, type ActionContext } from "borgo-framework";

export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  try {
    await api("POST /api/login", { body: { username: String(form.get("username")), password: String(form.get("password")) } });
  } catch (error) {
    if (!(error instanceof ApiError) || error.status >= 500) throw error;
    const said = error.json() as { error?: string; field?: string } | undefined;
    return { error: said?.error ?? "could not sign in", field: said?.field };
  }
  return redirect("/");
}
```

### Typed errors: what a route refuses with

New in 2.0. Until then an error crossing the bridge was a status and a string, and the cast above - `error.json() as { error?: string; field?: string }` - was the caller's word for what the handler writes. borgogen now reads that too: for every constant status of 400 or more it sees what the handler writes under it, and the route's entry carries the map.

```ts no-check
"POST /api/invites": {
  response: Invited; request: Invite$Request;
  errors: { 400: { error: string }; 404: Refusal; 413: { error: string }; 415: { error: string }; 422: { error: string; fields: Record<string, string> } }
};
```

`ApiError.is(error, route, status)` asks whether an error is that route's refusal with that status, and narrows it: `status` is the literal, and `json()` is the body the handler wrote under it.

```tsx
import { ApiError, type ActionContext } from "borgo-framework";

export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  try {
    await api("POST /api/tasks", { body: { title: String(form.get("title") ?? "") } });
  } catch (error) {
    // CreateTask answers 400 through borgo.BindError: json() is { error: string } | undefined
    if (ApiError.is(error, "POST /api/tasks", 400)) return { error: error.json()?.error ?? "not accepted" };
    // and 500 through http.Error, which is text: json() is undefined, the text is the body
    if (ApiError.is(error, "POST /api/tasks", 500)) return { error: error.body };
    throw error;
  }
  return { error: "" };
}
```

A status the route does not show is not offered: `ApiError.is(error, "POST /api/tasks", 418)` does not compile. With `BindValid` in the handler the same call takes `422`, and its `json()` is `{ error: string; fields: Record<string, string> } | undefined`.

What is in the map is what the code proves, and nothing else:

| The handler writes | The entry says |
| --- | --- |
| `borgo.JSON(w, 404, Refusal{…})`, `borgo.Error`, with a constant status - in the call, or handed to a helper as one: `fail(w, http.StatusNotFound, "…")` | `404: Refusal` |
| two shapes under one status | `409: Conflict \| Refusal` |
| `w.WriteHeader(403)` and then `json.NewEncoder(w).Encode(v)` | `403:` the type of `v` |
| `http.Error(w, "…", 418)`, `http.NotFound` | `418: undefined` - text is not JSON, and `json()` answers `undefined`; the text is `error.body` |
| `w.WriteHeader(502)` and a body written with `w.Write`, or no body | `502: unknown` |
| `borgo.BindError(w, err)` | `400`, `413` and `415` as `{ error: string }`; `422` as `{ error: string; fields: Record<string, string> }` where the route binds with `BindValid`; `500` on a `BindMultipart` route |
| the route is wrapped in `borgo.Authed` | `401: { error: string }` |
| a [`limit=`](#a-limit-on-the-directive) on its directive | `429: { error: string }` |

- **`json()` still admits `undefined`.** A proxy between the page and the api can answer the same status with a page of its own, and an error keeps the first 2 kB of its body. The type says what the handler writes, not that it was the handler that answered.
- **Where the analysis cannot see, the error is the general `ApiError`.** A status that is not a constant - a variable, a field of an error - is in no entry. Neither is a refusal a middleware answers, nor one of the framework's own: the `403` of the csrf check, the `429` of a body limit, a `502` with the api down. `error instanceof ApiError && error.status === 403` reads those as it always did, and code that reads only `.status`, `.message`, `.body`, `json()` and `fields()` compiles unchanged.
- **A `Validate` that returns `borgo.Refuse` takes `BindError` out of the map.** A `Refusal` carries any status and any body, decided at run time, so nothing `BindError` answers on that route can be promised; borgogen says so in a [note](#honest-limits).
- **The statuses offered are the route's.** `ApiError.is(error, "POST /api/invites", 401)` does not compile when the handler shows no `401`: the type is saying that check is the general one's to make.
- **The route is checked at run time too.** An `ApiError` carries the `route` it came from, so two calls in one `try` are told apart, and a `404` of the other one is not read with this one's body.
- **`.borgo/api-routes.json` has the same map** under `errors`, as text, and [`borgo openapi`](#an-openapi-document-borgo-openapi) writes it as responses.

The types are exported for a helper of your own: `ApiErrors<"POST /api/invites">` is the map, `ApiErrorStatus<…>` its statuses, and `ApiErrorOf<…, 422>` the narrowed error. `ApiErrorOf<…>` with no status is the union of them all, which narrows on `status` by itself - but no caught error is known to be one of them, which is why `is` takes the status.

The client forwards the browser's cookies on every call, so Go sees the session during server rendering, and forwards `Set-Cookie` back — which is what makes a login action actually log the browser in. `apiUrl` is the escape hatch: the raw base URL, for anything the typed client does not model.

Loader and action code is stripped from client bundles at build time, so server-only imports and secrets used there never reach the browser. CI greps the built assets for a sentinel string to keep that honest.

The same analysis types [WebSocket events](realtime.md#typed-events) from `borgo.Push` and `borgo.PushEach` calls.

### From the browser

A component that calls the api itself — on a click, a drop, a keystroke — imports the same client from the package, checked against the same map:

```tsx
"use client";

import { ApiError, api } from "borgo-framework";
import { useState } from "react";

export function Remove({ id }: { id: string }) {
  const [said, setSaid] = useState("");
  const remove = async () => {
    try {
      await api("DELETE /api/tasks/{id}", { params: { id } });
      setSaid("gone");
    } catch (error) {
      setSaid(error instanceof ApiError ? `refused: ${error.status}` : "offline");
    }
  };
  return <button onClick={remove}>Delete {said}</button>;
}
```

A component of a [page that hydrates whole](pages-and-routing.md#the-page-that-hydrates-whole) does the same, without the directive. For a change that the page should show, and show before the answer is there, [`useMutation`](mutations.md) is this call with that around it.

It is the page's own request: it crosses the proxy, with the session cookie the browser holds and the `X-CSRF-Token` header attached on unsafe methods, so there is no token to thread through. Rename the route in Go and this line stops compiling, like the ones on the server. Two differences from the client a loader is handed, both because of where it runs: a failed connection is not retried — it is the visitor's network, not an api restarting beside the render service — and a redirect the api answers with comes back as an `ApiError` of status 0, since a browser does not let a script read an unfollowed one. `apiFetch` is still there for what is not a typed route: a streamed response, a `Request` you built yourself.

On the server the imported `api` throws, naming the one to use: in a loader or an action, the `api` the context carries, and in a server component [`useApi()`](#in-a-server-component). Both reach Go without crossing the proxy.

### Two builds that meet

New in 2.0. The types check one build against itself. Two builds meet all the same: a tab opened before a deploy calls the api of the one after, and a front and a render service in [two containers](deploy.md#two-containers-the-split) are replaced one at a time. So a build has a name for what its two sides agreed on, the **bridge**: twelve hex digits over the routes, the shapes that cross them, what they refuse with, the events of the topics, the exports and the `check` rules. It is `bridge` in `.borgo/api-routes.json`. Renaming a Go type, moving a handler, editing a comment or building on another system leaves it as it was; a field, a type or a limit changed gives another.

- **A browser and an api of two bridges.** Every call of `api()`, of [`useMutation`](mutations.md) and of a loader says the bridge its code was built with, in `X-Borgo-Bridge`. The call is answered like any other - an old tab whose calls still fit goes on working - and counted, by route, in `borgo_bridge_skew_total`. That number falling to nothing after a deploy is when a field nobody reads any more can really go. The next navigation of such a tab loads the page whole, from the new build.
- **A front and a render service of two bridges.** The front reads the render service's with its route table and says it in the log, both values, once a minute ([`BORGO_E3126`](errors.md#borgo_e3126)). For the first minute nothing else happens, because a deploy looks just like this. After it, pages are answered `503` with a `Retry-After`, and `/readyz` too, with `"failed":["bridge"]`. The process goes on serving `/api` and the files, but **a balancer that follows `/readyz` sends this instance nothing at all**, the api included. In a rolling deploy that is what keeps visitors on the instances that match; with one instance it is the whole site. The front reads the table again once a second, in the background, and the pages are back at the first reading that matches: a deploy that takes less than the minute, by a second or more, refuses no page. Of several render services behind one address only the one that answers with the table is compared, and a pool of two builds may be no more than a line in the log.
- **Before the deploy**, [`borgo openapi diff`](#comparing-two-documents-borgo-openapi-diff) says which changes break the build that is live, rules included.

`borgo build` puts the bridge into the binary, the render build and the bundle. `borgo dev` puts it nowhere, and neither does a `go build` run by hand or one with `-ldflags` of your own in `GOFLAGS`: where one side does not say, nothing is compared. To say it yourself, add `-X github.com/LuigiDavideMicca/borgo/v2.bridge=<the digits>` to your `-ldflags`.

What it does not see is a handler that changes what a field *means* and not its type.

## Routes in TypeScript

New in 2.0. A file directly in `api/`, beside the Go ones, may declare API routes in TypeScript:

```ts no-check
// api/notes.ts
import { route, shape, field, refuse } from "borgo-framework/server";
import { db } from "@/lib/db";

/** Keeps a note. */
export const createNote = route("POST /api/notes/{project}", {
  input: shape({ title: field.text({ max: 200 }), pinned: field.boolean({ optional: true }) }),
  session: "required",
  limit: "20/1m",
  async handler({ input, params, session }) {
    const project = await db.projects.of(session.userId, params.project);
    if (!project) throw refuse(404, "no such project");
    return { id: await db.notes.insert({ ...input, project: project.id }) };
  },
});
```

It is a route like the Go ones: in the same map, typed by the same bridge, called by the same client. The body's type is the shape's, the answer's is what the handler returns.

```tsx no-check
const { id } = await api("POST /api/notes/{project}", { params: { project }, body: { title } });
```

A page may also import it and call it by its name. What the browser is sent is that one call, and nothing of the file: not the handler, not what it imports, not a string of it.

```tsx no-check
import { createNote } from "@/api/notes";

const { id } = await createNote({ title }, { params: { project } });
```

**It is the slower lane, and Go stays the fast path.** A Go route is answered by the process that holds the port. A TypeScript one is asked of the render service, over a second connection, and runs on the event loop that renders the pages. The same small answer written both ways ([`bench/ts-route.ts`](../bench/README.md#a-route-in-typescript-beside-the-same-in-go)) costs between one and two tenths of a millisecond more in TypeScript, and the machine answers less than half as many of them a second. That is nothing beside a query to a database. What does matter is a handler that *computes*: 50 ms of JavaScript are 50 ms in which that process renders no page and answers no other route. Write a route in TypeScript when what it needs is an npm package, or code the pages already have in `lib/`; write it in Go when it is hot, when it is heavy, or when nothing speaks for the other.

### What stands in front of it

Everything that stands in front of a Go route, because the front mounts it in the same mux and the render service is asked last: the CSRF check and the rule about other sites, `BORGO_MAX_INFLIGHT`, `api/middleware.go`, the security headers, the counters (with one label more, `runtime="ts"`), the access log, the trace. What a directive says of a Go route, the options say of this one, and the same Go code enforces it:

| option | what it is |
| --- | --- |
| `input` | the body, a `shape`. A route without one takes no body, and is answered `400` when it is sent one |
| `session: "required"` | `401` to a request without a session, from the front. Without it `session` is what there is, or `null` |
| `limit`, `by`, `store` | [`limit=` of the directive](#a-limit-on-the-directive): `"20/1m"`, and the names of a Go function and a Go variable of `api/` |
| `permit`, `on` | [the app's permission](permissions.md), by the action's name as `can()` takes it, and the wildcard that holds the id: `permit: "notes.delete", on: "id"`. Your `//borgo:permit` decides, in Go, before the handler is asked |
| `maxBody` | the largest body in bytes: 1 MiB unless it is said, 8 MiB at most. The front reads the body whole before the render service sees a byte |

In an app with [tenants](tenancy.md) the front finds out whose the request is, as for a Go route, and the handler has it as `tenant`: the public half. The private half does not leave Go.

A handler is given `input`, `params`, `session`, `tenant`, `can`, `canEach` and `signal`, which ends when the caller has gone or the front no longer waits. The session has been verified and cannot be written here: `SetSession` is Go's, because the secret is.

`await can("notes.edit", id)` asks [the app's permission](permissions.md) about whoever made the request, as `borgo.Can(r, …)` does in Go and as `permit` does in front: use `permit` where a no is the end of it, and `can` where the answer changes what is returned, with `throw refuse(403, "…")` for a no of your own. It answers while the handler runs, and is a no afterwards. An answer that asked leaves as `private, no-store`. Where nobody could decide the route is a `503` with `Retry-After`.

### The input

`field` has the vocabulary of the [`check` tags](#rules-written-once-check-tags), and is judged by the same rules: `text` (with `min`, `max` and `format`: `email`, `url`, `date`, `uuid`, `slug`), `choice`, `number` (`min`, `max`, `integer`), `boolean`, `list` of one of those, `object` and `objects` of a shape. A field has to be sent, and a text not empty, unless it is `optional`; a list that is not sent is an empty one. `objects` takes 1,000 rows unless its `max` says otherwise, 10,000 at most. What does not fit is a `422` with `fields` and `codes`, the body a Go form is refused with, and `rules("POST /api/notes/{project}")` gives a form of the browser the same rules before it sends.

The handler's `input` is made from the shape, name by name. What else was sent is dropped, and there is no way to turn the check off: what a handler reads has a rule, or it is not there.

**A body holds 10,000 objects at most**, however they nest, and a `null` in a list counts as one; the front counts them and answers `400` before the render service is asked. `maxBody` does not raise it: a megabyte of `{},` is 350,000 rows, and every one of them, judged against every field, is time in which that process renders no page. What a body costs is its objects times the fields of their shape, sent or not: 10,000 rows of 50 texts are 12 ms, and the dearest found, 10,000 rows of 50 lists, 30 ms for 30 KB sent. Give a list of wide rows a small `max`. A larger `maxBody` still costs what it takes to parse: an import of a long file is for Go.

The body is JSON and nothing else. A key is the one of the shape, letter for letter, where Go takes `Title` for `title`; and a value of the wrong type is a `422` here, a `400` in Go. A date is a text that was checked; a file goes to Go's [`Uploads`](#storing-and-serving-borgouploads), or to a page's action. There is no `"use server"`, no function without an address, and nothing that turns what a browser sent back into anything but the values of the shape.

**An address is public.** Importing the function does not make it private: anybody can send that request, with any body the shape lets through. What the caller may do is for `session`, `permit` and the handler to say, and an id in `input` is a claim to look up, not a fact.

### What it answers

What the handler returns, as JSON, with `200` and `Cache-Control: no-store`; `null` for nothing. `throw refuse(404, "no such note")` answers that status, 400 to 499, with `{"error": "no such note"}`, words you chose to send. Any other error is a `500` that says `internal server error` and no more; the error itself goes to the log and to [`onServerError`](api-reference.md). Under `borgo dev` its message is in the answer, as `dev`.

A return type JSON does not carry as it is - a `Date`, a `Map`, a function, a `Response` - does not compile. `return row.at.toISOString()`.

### What the build reads

The declarations are read from the source, not run, as `borgogen` reads Go. So `route()` is called at the top of a file directly in `api/`, as an `export const`, with its pattern and its options written there; a value may be a literal, a `const` of the same file, or a `shape`. A route in a function, in `lib/` or in a folder below `api/`, an option that is computed, an export that is no route: each stops the build with the file and the line ([`BORGO_E7017`](errors.md#borgo_e7017)). So does a pattern that a Go route has ([`BORGO_E7018`](errors.md#borgo_e7018)). Types may be exported. A `.ts` file of `api/` that does not import `borgo-framework/server` is no file of routes, and is left alone as before - but in an app with routes in TypeScript, code for the browser that reaches one, or any other file under `api/`, stops the build ([`BORGO_E4159`](errors.md#borgo_e4159)).

`borgo-framework/server` is imported in one way, `import { route, shape } from "borgo-framework/server"`, by its own names. An `import *`, an `import()`, a `require`, a name changed with `as`, a file that hands the names on, or the name as a text anywhere else in a file of `api/`: each stops the build, because a route the build does not see is one whose handler nothing would keep from the browser. And whatever the way in, every script the build made for a browser is searched for a route as the server runs it; one that holds it is not published.

An image needs what the routes import, so the Dockerfiles of the templates copy all of `api/` but its Go files and the hidden ones, such as a `.env`.

The generated files are the same ones: `.borgo/api-types.d.ts`, `.borgo/api-routes.json` (with `"runtime": "ts"`), `api/borgo.gen.go`. `borgo routes` marks the handler `(ts)`, and `borgo openapi` has the body and the refusals. The answer's type is TypeScript's to infer, so it is in `api()` and not in the document: `response` is `"unknown"` there, and a change of it alone changes neither the bridge nor `borgo openapi diff`.

### When they are slow, and when the render service is down

They have places of their own: half of `BORGO_MAX_RENDERS` at once, 32 unless it is set, 16 of them for one client. Every place of a page is still a page's. One more waits a second for a place and is then answered `503` with `Retry-After`. A handler that has not answered within `BORGO_RENDER_TIMEOUT` is `504`, its place is given back and its `signal` ends. JavaScript cannot be stopped from outside, though: a handler that ignores `signal` goes on in the render service, and one in a loop stops that process. [`BORGO_RENDER_PROCESSES`](performance.md) is the way out of the second; a limit on the route is the way to keep one caller from trying.

With the render service down, or killed in the middle of a call, these routes answer `503`, and the Go ones go on. Under `borgo start` the two halves live and end together, so that is a state of halves started apart. The same while the two halves are of different builds: the render service runs a route only when it has that very declaration, guards included, so a front of the last deploy cannot run one that has been given a `permit` since ([`BORGO_E3141`](errors.md#borgo_e3141)).

A promise the handler starts and does not wait for - `void mail.send(...)` - may be rejected: it is logged, told to [`onServerError`](api-reference.md), and the process goes on. Past 20 at once one in ten seconds is told, so that a reporter whose own work fails is no endless loop.

A loader that wants a route's work calls `api()` as for a Go one, and pays the way there and back; `borgo export` runs the routes its pages' loaders call. Two callers on the server share a function better: put it in `lib/`, and let the route and the loader import it. Called on the server, the imported route says so.

## What each route reads and answers: api-routes.json

Since 1.5.0 borgogen also writes `.borgo/api-routes.json`: one record per route, for whatever an app builds from its routes - an OpenAPI document, a list for an admin page, a client's query string - without reading the Go itself. Beside the method, the path, the handler's name, its doc comment and the two types of `api-types.d.ts`, each record says what the walk that finds `Bind` and `JSON` sees on its way:

```json
{
  "version": 1,
  "routes": [
    {
      "method": "GET",
      "path": "/api/messages",
      "pattern": "GET /api/messages",
      "handler": "history",
      "doc": "history lists the messages before a point.",
      "file": "api/messages.go",
      "line": 41,
      "response": "Array<Message> | null",
      "query": ["before", "limit"],
      "status": [200],
      "session": "required",
      "auth": ["session"]
    }
  ]
}
```

- **`file`** and **`line`**: new in 2.0, where the handler is written - the file from the app's root, with forward slashes on every system, and the line of its `func`. It is what an editor, or anything that lists routes, jumps to from an `api()` key. A closure handed to `borgo.Handle` is the line of the closure; a handler of another package of the module is that package's file (`users/list.go`); and a route mounted on a handler the app does not hold, `auth.LoginHandler`, is the line that mounts it. Adding the two fields does not raise `version`, by the rule below.
- **`query`**: the constant names the handler reads from the request's query - `r.URL.Query().Get("before")`, `.Has`, a `q := r.URL.Query()` read later as `q.Get("x")` or `q["x"]`, and `r.FormValue("x")` on a `GET`, `HEAD`, `DELETE` or `OPTIONS` route, where a form value is the query's. A helper that reads a name it is handed - `pageSize(r, "limit")` - is read with the name each call hands it, in the api package and in the module's other packages as far as the walk goes for types.
- **`status`**: every constant status under 400 the route answers with when it does what was asked - `borgo.JSON`, `w.WriteHeader`, `http.Redirect`, borgo's own handlers, mounted or called from yours (`LoginHandler` 200, `RegisterHandler` and `Signup` 201, `LogoutHandler` 204, `oidc.Flow`'s doors) - and `200` for an answer Go writes without naming one: `w.Write`, a `json.Encoder` on the writer, a buffer's `WriteTo(w)`, `io.Copy`, `fmt.Fprint`, a template executed into it, `http.ServeContent` or `ServeFile`, `Uploads.Serve`, `borgo.SSE`. A write after a status was written is the body of that answer and adds none. A status a helper is handed as a constant - `answer(w, http.StatusCreated, v)` - is read at the call; one that is not constant is left out, so an empty list is a route whose status the code does not say.
- **`session`**: `required` when the route is wrapped in `borgo.Authed`, or answers a request that has no session with an error, or with nothing: `if !ok { ...; return }` on the `ok` of `borgo.GetSession`, `!ok || !me.Admin`, the `else` of `if ok`, in the handler or in a helper it calls. A function of yours that only looks the user up, `currentUser(r) (User, bool)`, refuses nobody by itself: what the handler does with its answer counts. `optional` when it reads one and answers without; `none` when it never reads one. A session your `api/middleware.go` refuses without is not seen: that file decides by paths borgogen does not evaluate.
- **`auth`**: how a caller is known - `session` for borgo's session (the `borgo_session` cookie, or what the middleware set with `WithSession`), and `authorization` for a route that reads the `Authorization` header itself.
- **`errors`**: new in 2.0, [what the route refuses with](#typed-errors-what-a-route-refuses-with): the TypeScript of each body by its status, `"undefined"` for a text body and `"unknown"` for one the walk does not read. Left out of a route that shows none.
- **`notes`**: new in 2.0, [what the analysis could not follow](#honest-limits) in this route, a sentence each. Left out of a route read whole.
- **`rules`**: new in 2.0, the [`check` tags](#rules-written-once-check-tags) of the form the route binds, field by field. Left out of a route whose form has none. Beside the routes, `bridge` is [the name of what this build's two sides agreed on](#two-builds-that-meet).
- **`runtime`** and **`declared`**: new in 2.0, `"ts"` and the declaration in one line, on a [route written in TypeScript](#routes-in-typescript), and left out of every other.
- **`crossSite`**: new in 1.6, `true` on a route [other sites may post to](security.md#a-route-other-sites-may-post-to), and left out of every other.

The file is a record of the code, not a promise the code is checked against: what it cannot see is left out rather than guessed, as with the types. `version` changes when a field changes meaning; new fields may be added. It is under `.borgo/` with the rest and gitignored by the templates; `bun run build` and `borgo dev` write it.

Both generated files are committed to your repository, so a fresh clone typechecks before anyone runs `dev`. Keep them in sync the way this repo does: run the generator in CI and fail if the output differs from what is checked in.

A committed file can be older than the Go it describes - a route deleted on a branch that did not run `dev` - and then `tsc` reads the old routes, and a call to one that is gone typechecks. Every template's `bun run typecheck` is `go tool borgogen && tsc --noEmit`: the types are generated from `api/` before they are checked, so the committed copy never stands in for them. Run that, not `tsc` alone, in CI.

One trap worth knowing: TypeScript skips dot-directories, so `.borgo/api-types.d.ts` must be named explicitly in `tsconfig.json`:

```json
{ "include": ["**/*", ".borgo/api-types.d.ts"] }
```

Every template ships this. If your editor suddenly cannot find the route types, that line is the first thing to check.

## A list a page at a time: borgo.Page

New in 2.0. Every list longer than a screen needs the same three things - a limit with bounds, a position the client hands back, a response that says whether there is more - and every app spelled them its own way. `borgo.Page[T]`, `borgo.Cursor` and `borgo.Paging` are one spelling, so the TypeScript side walks any list the same way.

```go
type TaskRow struct {
	ID    int    `json:"id"`
	Title string `json:"title"`
}

// your database: the rows after an id, oldest first
func taskRowsAfter(id, n int) []TaskRow { return nil }

func ListTaskRows(w http.ResponseWriter, r *http.Request) {
	// ?limit= between 1 and 100, 20 when left out, and ?cursor=
	q, err := borgo.Paging(r, 20, 100)
	if err != nil {
		borgo.BindError(w, err) // 400, naming the bounds
		return
	}
	var after int
	if _, err := q.Cursor.Open(&after); err != nil {
		borgo.BadCursor(w) // 400: not a cursor this api gave out
		return
	}
	// one row more than the limit says whether there is a next page
	page, err := borgo.PageOf(taskRowsAfter(after, q.Limit+1), q.Limit, func(last TaskRow) any { return last.ID })
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	borgo.JSON(w, http.StatusOK, page)
}
```

```ts no-check
"GET /api/task-rows": { response: { items: Array<TaskRow>; next?: string }; errors: { 400: { error: string }; 500: undefined } };

// in a server component, or a loader: every page, or every item
import { pageItems, pages } from "borgo-framework";

for await (const page of pages((cursor) => api("GET /api/task-rows", { query: { limit: 50, ...(cursor && { cursor }) } }))) {
  rows.push(...page.items);
}
for await (const row of pageItems((cursor) => api("GET /api/task-rows", { query: cursor ? { cursor } : {} }))) {
  if (row.id > 500) break; // no further page is asked for
}
```

- **`Page[T]` is written `{"items": […], "next": "…"}`**: `items` is an array even when there are none - the one place [the nil slice trap](#the-nil-slice-trap) does not apply, because the type writes itself - and `next` is left out of the last page. borgogen types it exactly so, `{ items: Array<T>; next?: string }`.
- **The limit is enforced, not clamped.** `?limit=1000` on a route whose most is 100 is a `400` that names the bounds, so a client that asked for a thousand rows learns it did not get them. `borgo.PageLimit(text, usual, most)` is the same check for a limit read from somewhere else.
- **A cursor is opaque and sealed.** `borgo.NewCursor(position)` is the JSON of whatever the list is ordered by - an id, a struct of a timestamp and an id - with an HMAC-SHA256 over it; `Open` reads back only a cursor this api sealed, and answers `borgo.ErrCursor` for one that was changed, cut short, or made up. A client cannot turn one into a row it was never shown, or into an offset of a billion.
- **Sealed is not secret.** The position is encoded, not encrypted: a client that decodes the base64 reads it. Put in a cursor nothing the client may not know.
- **The key needs no sessions.** With a `SESSION_SECRET` the key is derived from it under a label of the cursor's own - a cursor is never a session's signature, nor the other way - so a cursor survives a restart, is read by every instance, and survives [a rotation](auth-and-sessions.md) through `SESSION_SECRET_PREVIOUS`. An app with no secret still pages: its key is made at the first cursor and lives as long as the process, which the log says once.
- **A `Cursor` is a string on the wire**, so it sits in a body read with `Bind` as well - `Cursor borgo.Cursor` with a `json:"cursor"` tag in the form - and is typed `string` both ways.
- **`pages` stops a list that never ends**: a cursor the api had already answered is an error, and so is a walk longer than `most` pages, 1000 unless given.
- **The empty cursor is the first page.** `Open` reports `false` and no error for it, and leaves the position as it was.

### Versioning an api: a prefix, not a mechanism

borgo has no api versions, and 2.0 does not add them: no header negotiated, no `version=` on the directive, no second set of generated types. The reason is the same as for the bridge itself. The app's own pages are built and deployed with its handlers, so for them there is one version, the current one, and a mechanism would be weight carried for a case that cannot occur.

A route somebody else calls - a mobile app in a store, a partner's integration - is a different contract, and the way to version it is the plainest one Go has: **a prefix in the path, and both handlers alive for as long as both are called.**

```go no-check
//borgo:route GET /api/v1/orders/{id}
func GetOrderV1(w http.ResponseWriter, r *http.Request) { /* the shape the old app reads */ }

//borgo:route GET /api/v2/orders/{id}
func GetOrderV2(w http.ResponseWriter, r *http.Request) { /* the new one */ }
```

- **The types follow by themselves.** Two patterns are two keys of `ApiRoutes` with two response types; a struct that changes becomes two structs, `OrderV1` and `OrderV2`, and the compiler keeps them apart. The pages call whichever they were written for.
- **Version what outsiders call, and nothing else.** `/api/v1/…` for the routes in the document you hand out, `/api/…` for the ones only the pages use. [`borgo openapi`](#an-openapi-document-borgo-openapi) writes every route; a consumer's document is that one filtered by prefix.
- **A middleware matches a version by its prefix**: `Matcher = []string{"/api/v1/"}` in [`api/middleware.go`](middleware-and-authorization.md) puts a deprecation header, or a key check, on one version and not the other.
- **Retire a version by its traffic**, not by a date: the [access log](deploy.md#request-ids-and-logs) says who still calls `/api/v1/`, and the day nobody does, the handlers and their types are deleted in one commit - and every `api()` call that still names them stops compiling.
- **Inside one version, add; do not change.** A new optional field breaks no reader. A field renamed, removed or retyped is the next prefix.

## An OpenAPI document: borgo openapi

New in 2.0. A mobile client, a partner, a tool that draws a reference do not read `api-types.d.ts`. `borgo openapi` writes what borgogen knows as an OpenAPI 3.1 document, from `.borgo/api-routes.json` and `.borgo/api-types.d.ts` and nothing else: no handler runs, and the Go is not read again.

```bash
go tool borgogen              # or bun run build, or borgo dev: whatever last wrote .borgo/
borgo openapi > openapi.json
borgo openapi --out openapi.json --title "Tasks API" --version 2.1.0 --server https://tasks.example
```

`--title` and `--version` default to the `name` and `version` of `package.json`. What the document holds, and where each part comes from:

| In the document | Read from |
| --- | --- |
| a path and a method per route | the pattern; `{name...}` is written `{name}` and described as the rest of the path, `{$}` is not written |
| path parameters | the pattern, each a required string |
| query parameters | `query`: the names the handler reads, each an optional string |
| the request body | `request`, the `$Request` shape: no property required, every one nullable, as the decoder accepts, except for what [`check` tags](#rules-written-once-check-tags) say, which is written in JSON Schema's words: `required`, `minLength` and `maxLength`, `minimum`, `minItems`, `enum`, `format`. A `BindMultipart` route lists `multipart/form-data` beside `application/json`, a file as `format: binary` |
| the responses | `status`, with the response type under each 2xx that carries a body; `errors`, [the refusals borgogen could prove](#typed-errors-what-a-route-refuses-with); `401` where the route answers nobody without a session; `429` for a [`limit=`](#a-limit-on-the-directive); `default` for a route whose status the code does not say |
| `security` | `session` and `auth`: the `borgo_session` cookie, required or optional, and the `Authorization` header for a route that reads it itself |
| `components.schemas` | every interface a route reaches, `TaskCreate$Request` spelled `TaskCreate.Request` because OpenAPI takes no `$` in a name |
| `x-borgo-handler`, `x-borgo-source` | the handler and its `file:line` |

- **The bytes are a function of the two files.** Keys are written in one order, so a document committed beside the code changes when the api does and at no other time; run it in CI after `go tool borgogen` and fail on a diff, as for the types.
- **A number is a `number`.** TypeScript does not say integer, and the document is written from the TypeScript, so an `int` field is `type: number`.
- **What it cannot read says so.** The text of a `//borgo:type` override is any TypeScript; where it is more than names, arrays, records, unions and literals, the schema is `{}` with a `description` that quotes it, never a guess.
- **`unknown` is no body.** A route whose response borgogen could not type has its status and no content.

## Comparing two documents: borgo openapi diff

New in 2.0, [provisional](api-stability.md). `borgo openapi diff <old> [<new>]` compares two OpenAPI documents and says which changes break a client written against the first. It reads any OpenAPI 3.0 or 3.1 document, JSON or YAML, not only borgo's own. Without `<new>`, the second document is this app's, as `borgo openapi` would write it now.

```bash
borgo openapi diff openapi.json                   # the document in git against the api as it is now
borgo openapi diff v1.yaml v2.yaml                # any two documents
borgo openapi diff openapi.json --json            # the report as one JSON object
borgo openapi diff openapi.json --allow-unknown   # fail only on a break, not on what it could not judge
borgo openapi diff openapi.json --timeout 120     # the seconds one comparison may take: 30 unless given
```

| Exit | Means |
| --- | --- |
| `0` | nothing changed, or nothing a client of the first document would feel |
| `1` | a breaking change, or a change it could not judge (`unknown`). `--allow-unknown` leaves only the breaking change |
| `2` | the check did not run to the end: a document cannot be read, is not OpenAPI 3.x, is not of OpenAPI's shape or writes a key twice ([BORGO_E5004](errors.md#borgo_e5004)), the arguments are wrong, or the comparison stopped at one of [its bounds](#its-bounds) - its time among them - before it had read both documents. No flag turns this into `0`. With `--json`, wrong arguments and an unread document print `{ version, ok: false, error }` (and `code` for the document) on the standard output too |

A change it could not judge fails the job by default, because "I could not tell" is not "it is safe": read each one, and pass `--allow-unknown` when the ones you have are understood. A job tells "the api broke" (`1`) from "the check did not run" (`2`).

**The recipe.** Keep the document of the last release in git, and compare in CI:

```bash
go tool borgogen                         # or bun run build
bunx borgo openapi diff openapi.json     # fails the job on a break, and on what it could not judge
```

and when a release is cut, or a break is meant, write the file again and commit it with the change: `bunx borgo openapi --out openapi.json`. The diff of that commit is the review of the contract.

This is also the check to run before a deploy, for the tabs that are open during it: a `max=80` that becomes `max=40` is a `maxLength` that went down, and breaks the page that still sends seventy characters. A `format` that appears or goes - `check:"email"` on a field that had none - is one it cannot judge, since a document may write `format` as a remark.

### The rules

A request travels from the client, so the new api must take everything the old one took. A response travels to it, so the new api must answer nothing the old one could not. The same change has opposite verdicts on the two sides:

| Change | In a request | In a response |
| --- | --- | --- |
| a field added, required | breaking | non-breaking |
| a field added, optional | non-breaking | non-breaking (breaking where the old object was `additionalProperties: false`: a client was told it would get no other field) |
| a field removed | non-breaking (breaking where the object takes no field it does not name) | breaking |
| a field added or removed where the object has a schema for the fields it does not name (`additionalProperties: {…}`) | as above, and the field's schema is compared with that one: the field was, or is now, one of the unnamed | a field added: the same |
| `type` written on one side only (`{properties}` against `{type: object, properties}`) | breaking when added, non-breaking when dropped | breaking when dropped, non-breaking when added |
| a field becomes required | breaking | non-breaking |
| a field becomes optional | non-breaking | breaking |
| a type narrowed (`string \| null` to `string`, `number` to `integer`, an alternative taken out of an `anyOf`) | breaking | non-breaking |
| a type widened, or changed to another | non-breaking when widened, breaking when changed | breaking |
| an enum loses a value, or appears where any value was taken | breaking | non-breaking |
| an enum gains a value, or goes | non-breaking | breaking |
| a bound tightened (`maxLength` down, `minimum` up) | breaking | non-breaking |
| a bound loosened | non-breaking | unknown |
| `pattern`, `format`, `multipleOf` or `uniqueItems` changed | unknown | unknown |
| `additionalProperties` closed (`false` where it was not) | breaking | non-breaking |
| `additionalProperties` opened (no longer `false`) | non-breaking | breaking: the answer may carry fields it never did |
| a field becomes `readOnly` | the field is no longer part of the request: as a field removed | no change |
| a field loses `readOnly` | the field is part of the request now: as a field added (breaking when required) | no change |
| a field becomes `writeOnly` | no change | the field is no longer part of the answer: breaking |
| a field loses `writeOnly` | no change | as a field added |
| `default` changed, added or removed | unknown, said as a behaviour change: [why](#a-default-that-changes) | info |
| any other keyword that differs (`contentEncoding`, `items` written as a list, `nullable` with no `type` or in a 3.1 document, a keyword of a later draft) | unknown | unknown |

`readOnly` and `writeOnly` are read on the field itself, straight or through its `$ref`. A required `readOnly` field is not asked of a request, so adding one is no change there.

What is written **beside** an `anyOf`, a `oneOf` or an `allOf` - `properties`, `required`, a bound - is compared by the rules above, whether or not the composition itself could be judged the same. One case is not: an `anyOf` written on one side only, with a keyword beside it (`string` against `{anyOf: [string, integer], maxLength: 2}`), is `unknown` - with nothing beside it, the other side is read as one alternative of it. What is written beside a `$ref` (OpenAPI 3.1) and differs is `unknown`.

A **type is the one written**. A schema with `properties` and no `type` takes a string as well as an object, so adding or dropping `type: object` beside the same `properties` is a type narrowed or widened, and is said; the fields are compared either way. `nullable` is read as `null` among the types in a document of OpenAPI 3.0 only: from 3.1 on it is not a keyword of the format, and one that differs is `unknown`.

And for an operation:

| Change | Verdict |
| --- | --- |
| a path or a method removed (also a path that was a `$ref` out of the document) | breaking |
| a path or a method added | non-breaking |
| a path parameter renamed (`/tasks/{id}` to `/tasks/{taskId}`) | no change |
| a parameter added: required / optional | breaking / non-breaking |
| a parameter removed | non-breaking |
| a parameter becomes required / optional | breaking / non-breaking |
| a parameter of the same name moved to another place (`query` to `header`) | breaking when it is required on either side; unknown when optional on both |
| a parameter written another way on the wire: `style`, `explode`, `allowReserved`, `allowEmptyValue`, `schema` against `content` | unknown |
| a request body added: required / optional; becomes required | breaking / non-breaking; breaking |
| a media type removed, from a request or a response | breaking |
| a media type added | non-breaking |
| a request body of `application/json` now read as `*/*` or `application/*` | non-breaking, and its schema is compared with the wider one's |
| the `encoding` of the parts of a request body changed | unknown |
| a 2xx status removed | breaking |
| a 2xx status added | unknown: a client that reads only the old ones meets a success it does not know |
| a range that became its codes (`2XX` to `200` and `201`) | non-breaking, and each is compared with what the range answered |
| a 4xx or 5xx status added or removed | non-breaking: [why](#an-answer-that-is-gone) |
| a 3xx status added or removed | unknown |
| `default` added or removed, beside a 2xx that is written | non-breaking |
| `default` added or removed, where no 2xx is written | removed: breaking; added: unknown - it stood for the success too |
| `security`: a caller the old document let in is no longer let in - a credential asked where none was, a scope added, a second scheme asked together with the first, one of two ways taken away | breaking |
| `security`: asks no more than it did - none asked any more, a scope dropped, one more way to call | info |
| a security scheme the old document uses changes how the credential is presented: its `type`, its `in`, its `name`, its `scheme` | breaking |
| the same scheme changes anything else (its flows, its addresses, `bearerFormat`) | unknown |
| `operationId` changed; `servers` changed, of the document, a path or an operation; `x-borgo-limit` changed | info: said, and not judged |

The optional parameter that moves is `unknown` and not non-breaking for one reason: a client that still sends it where it was gets an answer, and not the one it asked for - the filter is ignored, the page is the first one. Nothing in the document says whether that matters.

Five classes: `breaking`, `unknown`, `non-breaking`, `info`, and `incomplete` for the place where a comparison stopped. Each change carries the name of its rule (`response-property-removed`), the operation and the place in it, and a sentence. `--json` prints, version `1`:

```text
{
  version: 1,
  ok: boolean,               // complete, no breaking change, and no unknown one (unless --allow-unknown)
  complete: boolean,         // false: it stopped at a bound; a change of class "incomplete" says where. Exit 2
  counts: { breaking: number, incomplete: number, unknown: number, "non-breaking": number, info: number },
  // operations: for a change inside a schema shared by reference, the places that use it
  changes: Array<{ class: "breaking" | "incomplete" | "unknown" | "non-breaking" | "info", rule: string, where: string, message: string, operations?: string[] }>,
}
```

### Its bounds

A document made to be expensive costs a bounded amount of work, and a comparison that met a bound **is not a verdict**: it exits `2`, `ok` and `complete` are `false`, and the text and the JSON name the place where it stopped. What it found before that point is listed, and says nothing of the rest.

- a file over 16 MiB is refused before it is read;
- 30 seconds for one comparison, or the number `--timeout <seconds>` gives: past it the comparison stops as `out-of-time`. The clock is looked at between schemas, so a run ends a little after its time, not at it; reading and parsing the two files is before the clock starts, and the 16 MiB bound is what keeps that short;
- 200,000 schemas compared across the two documents;
- 64 levels of nesting: what is below is not read, the rest is;
- 20,000 values written out to tell one schema from another (an alternative of an `anyOf`, a composition), and 2,000,000 across the run. A schema reached by reference is written out once for each document, however many places use it.

### A default that changes

A `default` in a request - of a field of the body, of a parameter - is what the server does for a client that leaves the value out. When it changes, is added or is taken away, that client sends the same bytes and is served another way: ten results became a thousand. It is a change of behaviour, and no document says whether any client relied on it, so the comparison does not call it breaking and does not pass it either: it is `unknown`, rule `request-default-changed`, with "behaviour change" in its message, and fails the comparison like every `unknown` until you have read it (`--allow-unknown`). There is no class of its own for it: a third verdict would need a third flag and a new version of the report, to say what `unknown` already says - a person has to decide. In a response a `default` is a note about the value, and stays `info`.

### An answer that is gone

- **A 2xx that is gone is breaking.** A client written against the old document reads that answer: its body, or its being the success.
- **A 4xx or 5xx that is gone is non-breaking**, and so is one that is new. A client that was told of a `404` and no longer meets it has a branch that never runs; nothing it does fails. A client must already live with errors a document does not list - a proxy's `502`, a `429` - so a new one changes nothing it could rely on. What is lost is information, and the line says so.
- **A 3xx, added or gone, is `unknown`.** A client that followed the redirect, or read its `Location`, has lost a step; one that does not follow redirects - borgo's own client does not - meets, in a new one, an answer that is neither its success nor an error. Which it is depends on the client.
- **`default`** stands for every status the operation does not write. Beside a 2xx that is written it is the errors' shape, and is treated as an error status. Where no 2xx is written it was the success too: gone, it is breaking; new, it is `unknown`, as a new success is.
- **A range** (`2XX`, `4XX`) is read as its first digit says; one that became its codes is compared code by code.

### What it cannot judge

It says `unknown`, with the reason, rather than a verdict it cannot stand behind - and `unknown` fails the comparison unless `--allow-unknown` is given:

- **`allOf`, `oneOf`, `not`, `if`/`then`/`else`, `patternProperties`, `prefixItems`, `discriminator`.** Where the two sides are the same once their references are followed, nothing is said of them; where they differ, the change is `unknown`. `anyOf` alone is compared, as a set of alternatives: it is how borgo writes a union, and a list of types (`type: [string, number]`) is read as that many alternatives, so `string | number` that becomes `string` is one alternative taken out however the two sides write it. A field, a `required` or a `readOnly` written *inside* an `allOf` is not read as a field of the object: where it changes, the `allOf` differs and the verdict is `unknown`, never "no change".
- **A document that is not of OpenAPI's shape is not compared at all.** A `paths`, a path item, an operation, a request body, a response, a `content`, a `parameters` or a schema (with its `properties`, `items`, `allOf`…) that is there and is of another JSON type - `paths` a list, `get: "one"`, `requestBody: 5`, `schema: "garbage"` - is refused with the place named, exit `2`: it is not read as "nothing there", which would make a removed api look like no change. This checks those places and no others: it is not a validator of OpenAPI, and a document can be wrong in many ways it does not see (a `responses` with no status, a parameter with no `name`, a `type` that is no type).
- **A key written twice.** A document that writes one key twice in one object is refused, exit `2`, with the key and, for YAML, the line of the second: a reader keeps the last and says nothing, and which of the two the author meant is not in the file. JSON is checked on its text. YAML is checked by a scan of its own after the YAML reader has accepted it: block mappings by their indentation, flow mappings (`{ }`) by their braces, over several lines too; a block text (`|`, `>`), a quoted text and a comment are passed over; a key is compared as the text it reads to, so `200` and `"200"` are one key; the merge key `<<` may be written more than once. What the scan does not read, stated: a key written in the `? ` form, a key that is itself a mapping or a list, and two spellings of one plain value that YAML reads alike and that are not the same text (`0x10` and `16`, `~` and `null`) - none is a name OpenAPI has. Flow collections nested more than 256 deep are refused, not passed by.
- **A keyword it does not read** and that differs is `unknown`, by name. It reads `type`, `enum`, `const`, `properties`, `required`, `additionalProperties`, `items`, `anyOf`, the bounds, and the four of the table; descriptions, titles, examples and `x-` extensions are passed over.
- **A reference that leaves the document** - another file, an address - is never opened or fetched. The same text on both sides is not a change, and is said once as `info` (`…-reference-not-opened`): what it names was not read, so "no change" there is not "compared". Anything else is `unknown`. So is a reference that names nothing, or leads back to itself.
- **A removed field and an added one are two changes**, never a rename. A parameter renamed is one removed and one added.
- **Examples and descriptions** are not compared. A `default` that changes is said (`info`) and not judged; a narrower *enum* in a response is non-breaking by the rule above, though a client that switched on every value may have dead code.
- **Response headers are compared as the fields of an answer are**: one removed, or one that may now be left out, is breaking; a new one is not; its schema is compared in the response's direction. A header named `Content-Type` is passed over, as OpenAPI says. A header written another way on the wire - its `style`, its `explode`, a `schema` against a `content` - is `unknown` (`response-header-serialization-changed`), with the defaults OpenAPI gives a header (`simple`, not exploded) read as written.
- **A parameter of a media type** - `charset`, a profile, a version - that changes is `unknown`: the media type is matched without its parameters, and whether a client reads the new form is not in the document. Where one type is written twice with different parameters, the first is read. A response that goes from `application/json` to `*/*` is a media type removed; only a request is matched to a wider type. Of a parameter carried in `content`, the first media type is read.
- **Security beyond the requirement.** The schemes and scopes an operation asks are compared, and how a used scheme is presented. Whether a token the client holds is still *issued* - an OAuth flow, an OpenID Connect address - is `unknown` when it changes; a scheme no operation of the old document asks for is passed over.
- **A path item that is a `$ref` with operations beside it** (3.1) is read as the two together. A field written in both places - the same method beside the reference and in what it names - is `unknown` (`path-reference-siblings`) where the two documents differ: which of the two is the path's the format does not say.
- **Scopes that are not a list of names** (`security: [{ oauth: "read write" }]`) are not read as "no scope asked": where the requirement differs, it is `unknown`.
- **Callbacks, webhooks and links** are not compared. Where they differ between the two documents - a shared schema that changed is enough - one `unknown` says so for the operation, the answer or the document.
- **Two paths at one address.** `/tasks/{id}` and `/tasks/{taskId}` are one address, and a variable renamed in its place is no change. A new document that writes both is `path-ambiguous`, breaking: which of them answers is not something a document says. Where the old document already had both, it is `unknown`, and each is compared with the path written the same way. `/a` and `/a/`, `/Tasks` and `/tasks` are different paths.
- **Meaning.** A field that keeps its name and type and changes what it holds - cents to euros - is not in the document. Neither is a server that moved: `servers` is said, not judged.
- **A change behind a shared schema is one change.** Where both documents reach it by the same reference, it is reported once, at the schema - `#/components/schemas/Task.done` - with the list of places that use it (`operations` in the JSON, `used by` in the text), and the request and the response sides stay two changes, because their verdicts differ. A parameter, a header or a response shared by reference is reported where it is used.

The rules are tested on documents `borgo openapi` wrote for the example app (`examples/tasks`) before and after edits of its Go types - a field no longer encoded, a `string` that became a `*string`, a request field of another type, a route moved behind `borgo.Authed` - each of which it reports as breaking.

## Honest limits

The bridge is static analysis, and it says `unknown` rather than guessing. From 2.0 it also says *where* it stopped: no blind spot is silent. Each place the walk does not follow is a **note** naming the route, the file and line, and the reason - printed as `borgogen: note: …` wherever the generator runs (`borgo dev`, `bun run build`, `go tool borgogen`), written to the route's `notes` in `.borgo/api-routes.json`, and listed by `borgo check` under `typed bridge`. A note is not a warning: it fails nothing, `--strict` included.

What 2.0 follows that 1.x did not:

- **an encoder kept in a variable**, `enc := json.NewEncoder(w)` and `enc.Encode(v)` later, where the variable is only ever encoded with;
- **a method of another package** of your module - `things.List(w, r)` on a `*things.Service` - matched by its receiver's type and its name;
- **a helper of another package that takes no `http.ResponseWriter` and no `*http.Request`** of its own, when the call hands it one inside something else: `reply.To(w).Thing(…)`, where `Reply` is a struct that holds the writer;
- **a value converted to `any` in the call**: `borgo.JSON(w, 200, any(x))` is typed as `x`.

What it still cannot see, and now says:

| The walk meets | The note |
| --- | --- |
| a helper **outside your module** that is handed the writer - a vendored or third-party `render.JSON(w, v)` | `… is outside this module and is handed the response writer: its source is not read` |
| a helper more than **three package hops** from the handler | `… is more than 3 package hops from the handler, so it was not followed` |
| a call through an **interface** that is handed the writer | `the method … is called through an interface …: which implementation runs is decided at run time` |
| a call of a **function value** - a field, a parameter, a package variable - that is handed the writer | `a function value is handed the response writer here …` |
| a **dynamically chosen type**: a variable of type `any`, or of any other interface, handed to `borgo.JSON` or an encoder | `… is handed a value whose static type is an interface …, so this answer is typed unknown` |
| a handler that is **not a function**, a closure or a conversion of one, or one declared outside the module - `borgo.Limit(…)(h)` mounted by hand is the usual one, and [`limit=`](#a-limit-on-the-directive) is its cure | `the handler of this route is not a function this generator reads …` |
| a handler that binds **more than one form**, one of them with `check` tags | `… the check tags are enforced, and rules() has none for this route` |
| a handler that binds through a **type parameter**, `T` or `Page[T]`, where a tag is or may be involved | `… rules() has none for this route: if it has check tags, borgo.BindValid enforces them, and any other Bind answers 500` |
| a `Validate` that returns `borgo.Refuse`, or one in a package the generator does not read | `… what borgo.BindError answers for this route is left out of its errors` |

A closure of the handler's own, `send := func(…) {…}` called in the same function, is read in place and says nothing. Anything reached through **reflection** is beyond both lists, and beyond a note: there is no call to hang it on.

And three things it does not try to be:

- **It is not a contract with anybody else.** The types are generated for the app's own pages, from the app's own handlers. From 2.0 [`borgo openapi`](#an-openapi-document-borgo-openapi) writes the same facts as an OpenAPI document for the readers who are not those pages; it describes what the code does today and promises nothing about tomorrow, so an api that outside parties call still wants its routes few, stable and [versioned by their path](#versioning-an-api-a-prefix-not-a-mechanism).
- **It does not choose how a list is ordered.** [`borgo.Page`](#a-list-a-page-at-a-time-borgopage) is a shape and a sealed cursor; what the cursor holds and the query that reads it are the database's, and yours.
- **It does not version the api.** The pages and the handlers ship in one deploy and change together, which is what makes the bridge safe; [a tab opened before a deploy](deploy.md) is sent to load the new page whole. A route other software depends on is [versioned by its path](#versioning-an-api-a-prefix-not-a-mechanism).

The escape hatch is visible, not silent: you get `unknown`, and a compile error at the point of use, rather than a plausible-looking type that is wrong.

One decoding subtlety, on the Go side rather than the TypeScript one: `encoding/json` matches field names case-insensitively and lets the last duplicate key win, so `{"Username":"a","username":"b"}` binds `b`, and `{"USERNAME":…}` still matches. `borgo.Bind` inherits this, because changing it would break the standard library's contract. The practical rule: never validate a JSON body in one layer and act on it in another — bind once, in the Go handler, and validate what *that* decode produced.
