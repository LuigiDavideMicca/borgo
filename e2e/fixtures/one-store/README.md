# one-store

The app `e2e/one-store.e2e.ts` builds and drives in a browser, for two things 1.4.1 added:

- **`shared` of `client.config.ts`**: `lib/store.ts` is imported by an island (`islands/Counter.tsx`, React) and by an entry of `client/` (`client/panel.ts`, plain DOM). Named in `shared`, it is one module in the browser: a click in either is seen by the other, and both show the same instance id.
- **A data collection of `content.ts`**: `data/runs/*.json`, reduced by a schema, and `data/people.yaml`, a list with `items`, read by `pages/benchmarks.tsx`.

Copied into `examples/tasks/borgo-*/` by the spec, where `borgo-framework` and `react` resolve.
