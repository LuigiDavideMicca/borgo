// The failures borgo names. A code is stable: BORGO_E#### means the same
// thing in every release of a major, appears in --json reports and in the dev
// overlay, and has a section of docs/errors.md. The words of a message are
// not part of that promise and may get clearer at any time.
export type ErrorEntry = {
  // one line: what went wrong, not how it is worded today
  meaning: string;
  // where it is raised: build, boot, dev, doctor, codegen
  where: "build" | "boot" | "dev" | "doctor" | "codegen" | "cli";
};

export const ERRORS: Record<string, ErrorEntry> = {
  // 1xxx: what 2.0 removed
  BORGO_E1001: { where: "codegen", meaning: "A Go file calls borgo.WriteJSON, which 2.0 removed." },
  BORGO_E1002: { where: "cli", meaning: "`borgo start` was given --front-only, which 2.0 removed." },
  BORGO_E1003: { where: "build", meaning: "The app has both style.scss and a style.css that imports Tailwind." },
  BORGO_E1004: { where: "build", meaning: "style.css is the app's only stylesheet and its first import is not Tailwind's." },
  // 2xxx: a boot refused for the environment
  BORGO_E2001: { where: "boot", meaning: "The app uses sessions and SESSION_SECRET is not set." },
  BORGO_E2002: { where: "boot", meaning: "A variable env.ts declares is missing or not valid." },
  // 3xxx: a request the CSRF check refused, explained under borgo dev
  BORGO_E3001: { where: "dev", meaning: "A form was posted to an /api route by a page of another origin." },
  BORGO_E3002: { where: "dev", meaning: "A request with a session carries no borgo_csrf cookie." },
  BORGO_E3003: { where: "dev", meaning: "A request carries two borgo_csrf cookies that disagree." },
  BORGO_E3004: { where: "dev", meaning: "A form was posted straight to an /api route." },
  BORGO_E3005: { where: "dev", meaning: "A request to /api that changes something has no X-CSRF-Token header." },
  BORGO_E3006: { where: "dev", meaning: "The X-CSRF-Token header does not match the borgo_csrf cookie." },
  // 4xxx: a build refused for what the app declares
  BORGO_E4001: { where: "build", meaning: "client.config.ts is not what the build can read." },
  // 5xxx: a command that cannot run where it was run
  BORGO_E5001: { where: "cli", meaning: "`borgo upgrade` was run outside the root of a borgo app." },
  // 6xxx: what borgo doctor fails on
  BORGO_E6001: { where: "doctor", meaning: "react or react-dom is older than the floor borgo-framework asks for." },
};

export const ERROR_DOCS = "errors.md";

// the anchor of a code's section in docs/errors.md
export const errorAnchor = (code: string): string => `${ERROR_DOCS}#${code.toLowerCase()}`;

// an Error that carries its code, for a --json report and the overlay
export class BorgoError extends Error {
  readonly code: string;
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BorgoError";
    this.code = code;
  }
}

export function errorCodeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^BORGO_E\d{4}$/.test(code)) return code;
  const inMessage = error instanceof Error ? /\bBORGO_E\d{4}\b/.exec(error.message)?.[0] : undefined;
  return inMessage;
}
