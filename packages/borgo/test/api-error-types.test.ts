// what a route refuses with, held by tsc itself as api-multipart-types.test.ts
// holds the bodies: every expectation written as code, every refusal as an
// expect-error directive that fails when unused. And the other half of the
// promise: code written before 2.0, which reads .status, .message, .body,
// json() and fields() off an ApiError, compiles as it did.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ApiError } from "../src/api";

const src = resolve(import.meta.dir, "../src/index.ts");

const probe = `
import { ApiError, type ApiClient, type ApiErrorOf, type ApiErrors, type ApiErrorStatus } from "borgo-framework";

interface Refusal { error: string; field?: string }
interface Conflict { with: number }

declare module "borgo-framework" {
  interface ApiRoutes {
    "POST /api/invites": {
      response: { seats: number };
      request: { email?: string | null };
      errors: { 400: { error: string }; 404: Refusal; 409: Conflict | Refusal; 418: undefined; 422: { error: string; fields: Record<string, string> }; 502: unknown };
    };
    // a route whose refusals the code does not show, and one written before 2.0
    "GET /api/plain": { response: { ok: boolean } };
  }
}

declare const api: ApiClient;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const same = <A, B>(_: Same<A, B> extends true ? true : never) => {};

export async function narrowed() {
  try {
    await api("POST /api/invites", { body: { email: "a@b.c" } });
  } catch (error) {
    if (ApiError.is(error, "POST /api/invites", 422)) {
      const status: 422 = error.status;
      const body = error.json();
      same<typeof body, { error: string; fields: Record<string, string> } | undefined>(true);
      // still an ApiError: everything it had is there
      error.fields().email?.toUpperCase();
      error.message.toUpperCase();
      error.body.slice(0, 1);
      return status;
    }
    if (ApiError.is(error, "POST /api/invites", 404)) {
      error.json()?.field?.toUpperCase();
      // @ts-expect-error a 404 of this route has no fields member in its body
      error.json()?.fields;
    }
    if (ApiError.is(error, "POST /api/invites", 409)) {
      const body = error.json();
      same<typeof body, Conflict | Refusal | undefined>(true);
    }
    if (ApiError.is(error, "POST /api/invites", 418)) {
      // text is no JSON
      const body = error.json();
      same<typeof body, undefined>(true);
      error.body.toUpperCase();
    }
    if (ApiError.is(error, "POST /api/invites", 502)) {
      const body = error.json();
      same<typeof body, unknown>(true);
    }
    // @ts-expect-error 401 is not a status the code shows for this route
    ApiError.is(error, "POST /api/invites", 401);
    // @ts-expect-error a route with no errors offers no status
    ApiError.is(error, "GET /api/plain", 404);
    // @ts-expect-error not a route
    ApiError.is(error, "GET /api/nope", 404);
    throw error;
  }
}

// the types by themselves
same<ApiErrorStatus<"POST /api/invites">, 400 | 404 | 409 | 418 | 422 | 502>(true);
same<ApiErrorStatus<"GET /api/plain">, never>(true);
same<ApiErrors<"GET /api/plain">, {}>(true);
export function handle(e: ApiErrorOf<"POST /api/invites">) {
  // every member is an ApiError, and the union narrows on its status
  const general: ApiError = e;
  if (e.status === 404) {
    const body = e.json();
    same<typeof body, Refusal | undefined>(true);
  }
  return general;
}

// written before 2.0, unchanged: the general error, a status and a string
export async function before() {
  try {
    return await api("GET /api/plain");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    if (!(error instanceof ApiError) || error.status >= 500) throw error;
    const said = error.json() as { error?: string; field?: string } | undefined;
    const fields: Record<string, string> = error.fields();
    const text: string = error.body;
    const status: number = error.status;
    return { said, fields, text, status, message: error.message, name: error.name };
  }
}
export const made = new ApiError(500, "body", "GET /api/plain");
`;

test("ApiError.is narrows an error to its route's refusal, and the general error reads as before", () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-api-errors-"));
  try {
    writeFileSync(join(dir, "probe.ts"), probe);
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: "es2022",
          lib: ["es2022", "dom"],
          module: "esnext",
          moduleResolution: "bundler",
          skipLibCheck: true,
          paths: { "borgo-framework": [src.replaceAll("\\", "/")] },
        },
        files: ["probe.ts"],
      }),
    );
    const run = Bun.spawnSync(["bunx", "tsc", "-p", dir], { stdout: "pipe", stderr: "pipe" });
    const out = run.stdout.toString() + run.stderr.toString();
    expect(out.trim(), out).toBe("");
    expect(run.exitCode).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

test("ApiError.is asks the status and the route, at run time too", () => {
  const error = new ApiError(422, '{"error":"some fields are not acceptable","fields":{"email":"an address is needed"}}', "POST /api/invites");
  expect(error.route).toBe("POST /api/invites");
  // the probe's routes are not this program's: the checks are the runtime's
  const is = ApiError.is as (error: unknown, route: string, status: number) => boolean;
  expect(is(error, "POST /api/invites", 422)).toBe(true);
  expect(is(error, "POST /api/invites", 404)).toBe(false);
  expect(is(error, "POST /api/tasks", 422)).toBe(false);
  expect(is(new Error("x"), "POST /api/invites", 422)).toBe(false);
  expect(is(undefined, "POST /api/invites", 422)).toBe(false);
  expect(error.message).toBe("api POST /api/invites responded 422");
});
