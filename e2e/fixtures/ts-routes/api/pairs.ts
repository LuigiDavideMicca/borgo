import { field, refuse, route, shape } from "borgo-framework/server";
import { HIDDEN, ran } from "../lib/hidden";

/** Says what it was sent. */
export const echo = route("POST /api/ts/echo", {
  input: shape({ title: field.text({ max: 200 }) }),
  handler: ({ input }) => (ran("echo"), { title: input.title }),
});
export const me = route("GET /api/ts/me", { session: "required", handler: ({ session }) => session as { name: string } });
export const word = route("GET /api/ts/word", { session: "required", handler: ({ session }) => session as unknown as string });
export const note = route("POST /api/ts/notes/{id}", { permit: "notes.write", on: "id", handler: ({ params }) => params.id });
export const limited = route("GET /api/ts/limited", { limit: "3/1h", handler: () => 1 });
export const limitedBy = route("GET /api/ts/limited-by", { limit: "2/1h", by: "ByUser", store: "Kept", handler: () => 1 });
export const closed = route("GET /api/ts/closed", { handler: () => 1 });
export const whose = route("GET /api/ts/tenant", { handler: ({ tenant }) => tenant.id });
export const slow = route("GET /api/ts/slow", { handler: async () => (await Bun.sleep(1500), 1) });

export const small = route("POST /api/ts/small", { input: shape({ title: field.text() }), maxBody: 64, handler: ({ input }) => input });
export const hang = route("GET /api/ts/hang", { handler: ({ signal }) => new Promise<number>((done) => signal.addEventListener("abort", () => (ran("aborted"), done(0)))) });
export const stuck = route("GET /api/ts/stuck", { handler: () => new Promise<number>(() => {}) });
export const boom = route("POST /api/ts/boom", {
  input: shape({ title: field.text() }),
  handler: ({ input }) => {
    if (input.title === "gone") throw refuse(410, "no longer here");
    throw Object.assign(new Error(`duplicate key ${HIDDEN} for ${input.title}`), { query: "insert" });
  },
});
export const ranSoFar = route("GET /api/ts/ran", { handler: () => ran() });
export const wild = route("GET /api/ts/files/{path...}", { handler: ({ params }) => params });
