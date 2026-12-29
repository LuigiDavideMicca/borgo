An app for e2e/two-builds.e2e.ts: a form whose rules are the `check` tags of
its Go struct, asked in the browser and enforced by the server, and a tab, a
front and a render service of two different builds. The spec copies it twice
into examples/tasks (where react and borgo-framework resolve), changes a rule
in one of the copies, builds both with borgo and starts them on loopback.
