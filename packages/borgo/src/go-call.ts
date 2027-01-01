// The render service's side of //borgo:export: what the generated .borgo/go.ts
// calls. Self-contained on purpose - "borgo-framework/internal" is imported by
// the client entries too, so nothing here may pull a server module into a
// browser bundle; process.env and fetch are only touched when a call is made.

import type { RuleRefusal } from "./rules";

/**
 * An error a Go export returned, or a panic it contained. `message` is the
 * Go error's text; `status` is 200 for a returned error, 400 for a call that
 * did not fit the function (a stale build), 422 for an argument its `check`
 * tags refuse, with the `fields` and `codes` of a form's 422, 500 for a panic.
 */
export class GoError extends Error {
  constructor(
    public readonly exportName: string,
    message: string,
    public readonly status: number,
    public readonly fields: Record<string, string> = {},
    public readonly codes: Record<string, RuleRefusal> = {},
  ) {
    super(message);
    this.name = "GoError";
  }
}

// through globalThis and not the bare global: this module is reachable from
// the browser program, where `process` has no type and no value
const env = (): Record<string, string | undefined> =>
  (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

const connRefused = (err: unknown) => {
  const e = err as { code?: string; message?: string };
  return e?.code === "ConnectionRefused" || e?.code === "ECONNREFUSED" || /unable to connect|refused/i.test(e?.message ?? "");
};

/** Not for application code: the generated .borgo/go.ts calls this. */
declare global {
  // the boot this render process is of, set by the server (server.ts)
  var __BORGO_BOOT__: string | undefined;
}

export async function callExport<T>(name: string, args: unknown[]): Promise<T> {
  const port = env().API_PORT;
  const key = env().BORGO_INTERNAL_KEY;
  // BORGO_LINK_DIR: the api is on a socket. The server decided that and left
  // a mark with the fetch that reaches it (installLink of link.ts, read by
  // its symbol because this file imports nothing); the environment is not
  // asked, so this cannot disagree with the server
  const link = (globalThis as unknown as Record<symbol, { origin: string; fetch: typeof fetch } | undefined>)[Symbol.for("borgo.link")];
  // the variables without the mark: a process that inherited a render
  // service's environment and is not one. The api is on no port here, and
  // the key is sent to nobody
  if (!link && env().BORGO_LINK_DIR && env().BORGO_DEV !== "1") {
    throw new Error(
      `go export ${name}: BORGO_LINK_DIR is set and this process is not the render service that listens there: the api is reached through the socket the render service opened, and the key of the link is not sent from anywhere else`,
    );
  }
  if ((!port && !link) || !key) {
    throw new Error(
      `go export ${name}: this process is not a borgo render service (API_PORT and BORGO_INTERNAL_KEY are unset). Exports are called from middleware.ts, loaders and actions, never from the browser`,
    );
  }
  const url = `${link ? link.origin : `http://127.0.0.1:${port}`}/__borgo/export/${name}`;
  const send = link ? link.fetch : fetch;
  const init = {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Borgo-Internal": key, ...(globalThis.__BORGO_BOOT__ ? { "X-Borgo-Boot": globalThis.__BORGO_BOOT__ } : {}) },
    body: JSON.stringify(args),
    // the key stays on loopback: a redirect is never followed with it
    redirect: "manual" as const,
  };
  // by its symbol, as the link above: an app that asks no permission has none
  const over = (globalThis as unknown as Record<symbol, { current?: (() => { exported(): () => void } | undefined) | null } | undefined>)[Symbol.for("borgo.permissions")]?.current?.()?.exported();
  try {
    return await answered<T>(name, url, init, send);
  } finally {
    over?.();
  }
}

async function answered<T>(name: string, url: string, init: RequestInit, send: typeof fetch): Promise<T> {
  // dev restarts go on every .go edit, so a refused connection is routine there
  const retries = env().BORGO_DEV === "1" ? 15 : 3;
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await send(url, init);
      break;
    } catch (err) {
      if (attempt >= retries || !connRefused(err)) throw err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(`go export ${name}: answered ${res.status} with a body that is not json`);
  }
  const answer = body as { result?: T; error?: unknown; fields?: Record<string, string>; codes?: Record<string, RuleRefusal> };
  if (answer && typeof answer.error === "string") throw new GoError(name, answer.error, res.status, answer.fields, answer.codes);
  if (!res.ok) throw new Error(`go export ${name}: answered ${res.status}`);
  // an absent result is Go's nil, which json writes as null
  return (answer?.result ?? null) as T;
}
