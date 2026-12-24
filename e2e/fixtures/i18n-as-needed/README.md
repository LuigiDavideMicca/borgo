An app for e2e/i18n-as-needed.e2e.ts: `localePrefix: "as-needed"` - the default
language at the addresses a site in one language would have, the others under
theirs - with a slot and an intercepted page under `pages/[lang]/`. The spec
copies it into examples/tasks (where react and borgo-framework resolve), builds
it with borgo and starts it on loopback.
