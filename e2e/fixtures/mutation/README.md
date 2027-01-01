An app for e2e/mutation.e2e.ts: `useMutation` in a browser, against a server
whose answers wait. Each `POST` and `DELETE` of the list is held until the spec
asks `/hold/release`, which says with what status it ends, so the order of the
answers is the spec's and not the machine's. The spec copies it into
examples/tasks (where react and borgo-framework resolve), builds it with borgo
and starts it on loopback.
