# Upgrade steps for 2.0

What `borgo upgrade` does for each break of 2.0: how it finds the places a break applies, and the rewrite it makes there, or the step it leaves for a person with the file and the line. One heading per area; every break listed in [upgrading](../upgrading.md#20) has a row.

## Typed bridge

| Break | Detection rule | Rewrite, or manual step |
| --- | --- | --- |
| `ApiError` has a public `route: string` | a class that `extends ApiError` and declares a member named `route` (`tsc`: `TS2416` on the member) | manual: rename the subclass's member; listed with file and line |
| A route typed `unknown` in 1.7 has a type in 2.0 (stored encoder, cross-package method, writer held in a struct, `any(v)`) | after regenerating: an `as <Type>` applied to the result of an `api("…")` call whose `ApiRoutes` entry changed from `response: unknown` between the committed and the regenerated `api-types.d.ts` (`tsc`: `TS2352` at the cast) | manual: delete the cast or correct the hand-written type; listed with file, line, the route and its new response type |
| `.borgo/api-types.d.ts` gains `errors` per route | the committed file differs from what `go tool borgogen` writes | rewrite: run borgogen, leave the file staged for the commit |
| `borgogen: note:` lines on standard error | a script in `package.json` or a CI workflow that greps borgogen's output for `borgogen:` | manual: match `borgogen: warning:` or the exit code; listed with file and line |
| `borgo.Handle(pattern, borgo.Limit(n, d, nil)(h))` with constant `n` and `d` leaves `h` untyped (not a break: an offered rewrite) | a `borgo.Handle` call whose handler is `borgo.Limit(<int literal>, <constant duration>, nil)(<identifier>)` with `<identifier>` a function of `api` | rewrite on confirmation: delete the call, put `//borgo:route <pattern> limit=<n>/<d>` on the function; a `Limit` with a key function or kept in a variable shared by two routes is left, listed with file and line |
