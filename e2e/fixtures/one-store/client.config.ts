import { defineClient } from "borgo-framework";

// lib/store.ts is one module for islands/ and client/: without this line each
// bundle holds its own copy, and a click in one is not seen by the other
export const client = defineClient({ shared: ["./lib/store.ts"] });
