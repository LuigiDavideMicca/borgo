import { defineEnv } from "borgo-framework";

export const env = defineEnv({
  server: { VAULT_WORD: { default: "vault-default-word" } },
  client: { BORGO_PUBLIC_NAME: { default: "public-name" } },
});
