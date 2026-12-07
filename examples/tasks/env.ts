import { defineEnv } from "borgo-framework";

// the app's declared environment: validated before the server binds, typed at
// the call site. server values stay on this machine; client values carry the
// BORGO_PUBLIC_ prefix and ride into the bundle through the build's define.
export const env = defineEnv({
  server: {
    // the sqlite file the go api opens - declared so a malformed environment
    // is a named boot refusal, not a first-request surprise
    DB_PATH: { default: "tasks.db" },
    // where borgo.Uploads keeps attachments: gitignored in development, a
    // volume in a container (the Dockerfile sets /data/uploads)
    UPLOADS_DIR: { default: "uploads" },
    HTTP_TIMEOUT_MS: { type: "number", default: 30_000 },
    // the contact form (pages/contact.tsx): a Postgres for its queue of
    // letters, and the mail server that sends them. Unset, the form says it is
    // not set up here; set, api.StartContact refuses a boot missing the rest
    DATABASE_URL: { type: "url", optional: true },
    SMTP_HOST: { optional: true },
    SMTP_PORT: { type: "port", default: 587 },
    SMTP_USERNAME: { optional: true },
    SMTP_PASSWORD: { optional: true },
    CONTACT_FROM: { optional: true },
    CONTACT_TO: { optional: true },
    // ci plants a value here and greps the built assets for it: a server
    // variable must never reach the browser
    ENV_SENTINEL: { optional: true },
  },
  client: {
    BORGO_PUBLIC_APP_NAME: { default: "tasks" },
  },
});
