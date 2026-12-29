import { defineClient } from "borgo-framework";
import { solid } from "borgo-framework/adapters/solid";
import { svelte } from "borgo-framework/adapters/svelte";
import { vue } from "borgo-framework/adapters/vue";

export const client = defineClient({ adapters: [svelte(), vue(), solid()], shared: ["./lib/store.ts"] });
