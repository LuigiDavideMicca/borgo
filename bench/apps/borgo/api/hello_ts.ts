import { route } from "borgo-framework/server";

// GET /api/hello again, written in TypeScript: what bench/ts-route.ts sets
// beside the Go one. No scenario of run.ts asks for it
export const helloTs = route("GET /api/hello-ts", { handler: () => ({ message: "hello, world" }) });
