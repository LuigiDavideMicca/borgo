import { defineContent, type CollectionsOf, type StandardSchemaV1 } from "borgo-framework";

// What a run of the benchmark is cut down to: the figures the page draws. A
// Standard Schema written by hand, so that the fixture needs no schema
// library; zod's .transform() does the same in an app.
type Run = { captured: string; by: string; fastest: string; best: number };
const run: StandardSchemaV1<unknown, Run> = {
  "~standard": {
    version: 1,
    vendor: "one-store",
    validate(value) {
      const v = value as { capturedAt?: unknown; by?: unknown; results?: Array<{ app: string; requestsPerSec: number }> };
      if (typeof v.capturedAt !== "string") return { issues: [{ message: "Expected a time", path: ["capturedAt"] }] };
      if (typeof v.by !== "string") return { issues: [{ message: "Expected a person", path: ["by"] }] };
      if (!Array.isArray(v.results) || v.results.length === 0) return { issues: [{ message: "Expected results", path: ["results"] }] };
      const first = [...v.results].sort((a, b) => b.requestsPerSec - a.requestsPerSec)[0]!;
      return { value: { captured: v.capturedAt, by: v.by, fastest: first.app, best: first.requestsPerSec } };
    },
  },
};

type Person = { id: string; name: string };
const person: StandardSchemaV1<unknown, Person> = {
  "~standard": {
    version: 1,
    vendor: "one-store",
    validate(value) {
      const v = value as { id?: unknown; name?: unknown };
      if (typeof v.id !== "string" || typeof v.name !== "string") return { issues: [{ message: "Expected an id and a name" }] };
      return { value: { id: v.id, name: v.name } };
    },
  },
};

export const content = defineContent({
  collections: {
    // data/runs/*.json, newest first; who ran each is a person of the list below
    runs: { dir: "data/runs", kind: "data", schema: run, references: { by: "people" }, sort: (a, b) => (a.slug < b.slug ? 1 : -1) },
    people: { file: "data/people.yaml", kind: "data", items: true, schema: person },
  },
});

declare module "borgo-framework" {
  interface ContentCollections extends CollectionsOf<typeof content> {}
}
