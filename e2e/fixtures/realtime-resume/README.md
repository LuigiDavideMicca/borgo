An app for e2e/realtime-resume.e2e.ts: a topic that is kept (`borgo.Keep`), a
reader key (`borgo.ReaderKey`) and a page that subscribes with `resume: true`,
in a browser whose connection the spec cuts. The spec copies it into
examples/tasks (where react and borgo-framework resolve), builds it with borgo
and starts it on loopback. Its routes are GETs that change state: a fixture,
asked by the spec alone.
