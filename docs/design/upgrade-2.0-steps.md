# Upgrade steps for 2.0

What `borgo upgrade` does for each break of 2.0: how it finds the places a break applies, and the rewrite it makes there, or the step it leaves for a person with the file and the line. One heading per area; every break listed in [upgrading](../upgrading.md#20) has a row.

## Typed bridge

| Break | Detection rule | Rewrite, or manual step |
| --- | --- | --- |
| `ApiError` has a public `route: string` | a class that `extends ApiError` and declares a member named `route` (`tsc`: `TS2416` on the member) | manual: rename the subclass's member; listed with file and line |
