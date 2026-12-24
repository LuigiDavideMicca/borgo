// The failures borgo names. A code is stable: BORGO_E#### means the same
// thing in every release of a major, appears in --json reports and in the dev
// overlay, and has a section of docs/errors.md. The words of a message are
// not part of that promise and may get clearer at any time.
export type ErrorEntry = {
  // one line: what went wrong, not how it is worded today
  meaning: string;
  // where it is raised: build, boot, dev, doctor, codegen
  where: "build" | "boot" | "dev" | "doctor" | "codegen" | "cli" | "render";
};

export const ERRORS: Record<string, ErrorEntry> = {
  // 1xxx: what 2.0 removed, or left without effect
  BORGO_E1001: { where: "codegen", meaning: "A Go file calls borgo.WriteJSON, which 2.0 removed." },
  BORGO_E1002: { where: "cli", meaning: "`borgo start` was given --front-only, which 2.0 removed." },
  BORGO_E1003: { where: "build", meaning: "The app has both style.scss and a style.css that imports Tailwind." },
  BORGO_E1004: { where: "build", meaning: "style.css is the app's only stylesheet and its first import is not Tailwind's." },
  BORGO_E1005: { where: "cli", meaning: "A command was given --tailwind, which decides nothing since 2.0." },
  // 2xxx: a boot refused for the environment
  BORGO_E2001: { where: "boot", meaning: "The app uses sessions and SESSION_SECRET is not set." },
  BORGO_E2002: { where: "boot", meaning: "A variable env.ts declares is missing or not valid." },
  BORGO_E2003: { where: "boot", meaning: "env.ts declares a variable in a way it cannot be declared." },
  // 3xxx: a request the CSRF check refused, explained under borgo dev
  BORGO_E3001: { where: "dev", meaning: "A form was posted to an /api route by a page of another origin." },
  BORGO_E3002: { where: "dev", meaning: "A request with a session carries no borgo_csrf cookie." },
  BORGO_E3003: { where: "dev", meaning: "A request carries two borgo_csrf cookies that disagree." },
  BORGO_E3004: { where: "dev", meaning: "A form was posted straight to an /api route." },
  BORGO_E3005: { where: "dev", meaning: "A request to /api that changes something has no X-CSRF-Token header." },
  BORGO_E3006: { where: "dev", meaning: "The X-CSRF-Token header does not match the borgo_csrf cookie." },
  BORGO_E3007: { where: "dev", meaning: "A page's form was posted with no CSRF field." },
  BORGO_E3008: { where: "dev", meaning: "The CSRF field of a page's form does not match the borgo_csrf cookie." },
  BORGO_E3009: { where: "dev", meaning: "A page's form was posted by a page of another origin." },
  // 4xxx: a build refused, or warned, for what the app declares
  BORGO_E4001: { where: "build", meaning: "client.config.ts is not what the build can read." },
  BORGO_E4002: { where: "build", meaning: "A page file has a catch-all segment that is not the last one." },
  BORGO_E4003: { where: "build", meaning: "Two page files route the same address." },
  BORGO_E4004: { where: "build", meaning: "Two page files claim one address through a route group." },
  BORGO_E4005: { where: "build", meaning: "A slot folder, or a file in one, is not what a slot can be." },
  BORGO_E4006: { where: "build", meaning: "An interceptor is not written where, or for what, one can stand." },
  BORGO_E4007: { where: "build", meaning: "The app still names the address a route group had in 1.x." },
  BORGO_E4008: { where: "render", meaning: "The guard export of a page or a layout is not a function." },
  BORGO_E4009: { where: "render", meaning: "A layout's loader returned a key that is the name of one of its slots." },
  // 5xxx: a command that cannot run where it was run
  BORGO_E5001: { where: "cli", meaning: "`borgo upgrade` was run outside the root of a borgo app." },
  // 6xxx: the checks of borgo doctor: a failing check carries its own
  BORGO_E6001: { where: "doctor", meaning: "react or react-dom is older than the floor borgo-framework asks for." },
  BORGO_E6002: { where: "doctor", meaning: "bun is missing from PATH, does not answer, or is older than the floor." },
  BORGO_E6003: { where: "doctor", meaning: "The bun the render service would run is missing or older than the floor." },
  BORGO_E6004: { where: "doctor", meaning: "The bun on PATH is a shim that starts another bun." },
  BORGO_E6005: { where: "doctor", meaning: "A second bun of another version is on PATH." },
  BORGO_E6006: { where: "doctor", meaning: "engines.bun of package.json cannot be read, or asks for less than borgo does." },
  BORGO_E6007: { where: "doctor", meaning: "go is missing from PATH, does not answer, or is older than the floor." },
  BORGO_E6008: { where: "doctor", meaning: "A node on PATH that a tool may pick in place of bun." },
  BORGO_E6009: { where: "doctor", meaning: "docker is missing or its server does not answer." },
  BORGO_E6010: { where: "doctor", meaning: "The public port is not a port, or is in use." },
  BORGO_E6011: { where: "doctor", meaning: "The api's internal port is not a port, or is in use." },
  BORGO_E6012: { where: "doctor", meaning: "The disk has too little free space for an install and a build." },
  BORGO_E6013: { where: "doctor", meaning: "The dev api binary cannot be replaced: a process holds it." },
  BORGO_E6014: { where: "doctor", meaning: "The generated api types are missing or older than a file of api/." },
  BORGO_E6015: { where: "doctor", meaning: "The dependencies are not installed." },
  BORGO_E6016: { where: "doctor", meaning: "The installed react, react-dom or borgo tooling does not fit this borgo." },
  BORGO_E6017: { where: "doctor", meaning: "images/ is used and no image encoder is installed." },
  BORGO_E6018: { where: "doctor", meaning: "A page declares a card and the card renderer is not installed." },
  BORGO_E6019: { where: "doctor", meaning: "A folder the build writes into is not writable." },
  BORGO_E6020: { where: "doctor", meaning: "The browsers of Playwright are not installed." },
  BORGO_E6021: { where: "doctor", meaning: "A folder of pages/ is in parentheses: a route group since 2.0." },
  BORGO_E6022: { where: "doctor", meaning: "A folder of pages/ starts with @: a slot since 2.0." },
  BORGO_E6023: { where: "doctor", meaning: "A page or a layout exports guard: run before its loaders since 2.0." },
  BORGO_E6024: { where: "doctor", meaning: "A package of packages.ts is built for a range of borgo this one is outside of." },
  BORGO_E6025: { where: "doctor", meaning: "Packages write types under .borgo/packages/ and tsconfig.json does not include them." },
  // 7xxx: a //borgo:route directive borgogen cannot read
  BORGO_E7001: { where: "codegen", meaning: "A //borgo:route directive writes one attribute twice." },
  BORGO_E7002: { where: "codegen", meaning: "An attribute of a //borgo:route directive is not written the way it is read." },
  BORGO_E7003: { where: "codegen", meaning: "A //borgo:route directive has an attribute borgogen does not know." },
  BORGO_E7004: { where: "codegen", meaning: "A //borgo:route directive has by= or store= and no limit=." },
  BORGO_E7005: { where: "codegen", meaning: "The limit= of a //borgo:route directive is not N/duration." },
  BORGO_E7006: { where: "codegen", meaning: "The by= of a //borgo:route directive does not name a func(*http.Request) string of the package." },
  BORGO_E7007: { where: "codegen", meaning: "The store= of a //borgo:route directive does not name a borgo.LimitStore of the package." },
  BORGO_E7008: { where: "codegen", meaning: "A cross-site route is not a POST." },
  BORGO_E7009: { where: "codegen", meaning: "A cross-site route needs a session, which it is never lent." },
  // 9xxx: packages - packages.ts (90xx), a package mounted in Go (904x, 905x), what borgogen reads of a mounting (906x), and who registered what (9067-9074)
  BORGO_E9001: { where: "build", meaning: "packages.ts is not a list made by definePackages, or does not load." },
  BORGO_E9002: { where: "build", meaning: "A package's record has a field borgo does not know, or no valid name." },
  BORGO_E9003: { where: "build", meaning: "The pages of a package are not declared as a folder, a mount and a layout." },
  BORGO_E9004: { where: "build", meaning: "A setting of a package is not declared the way env.ts declares one, or lacks the package's prefix." },
  BORGO_E9005: { where: "build", meaning: "A package asks the content security policy for more than origins." },
  BORGO_E9006: { where: "build", meaning: "A head tag of a package is not one of the tags a package may add." },
  BORGO_E9007: { where: "build", meaning: "The style or bundler transform of a package is not what the contract takes." },
  BORGO_E9008: { where: "build", meaning: "An entry a package adds to content, the sitemap, feeds, llms, admin, types or agents is not in its shape." },
  BORGO_E9009: { where: "build", meaning: "A dev panel of a package is not declared with an id, a title and an entry, or its module does not build." },
  BORGO_E9010: { where: "build", meaning: "A command of a package is not a function under a plain name." },
  BORGO_E9011: { where: "build", meaning: "A package is built for a range of borgo this one is outside of." },
  BORGO_E9012: { where: "build", meaning: "What the packages of the app add is not what packages.lock.json accepted." },
  BORGO_E9013: { where: "build", meaning: "The folder of pages a package mounts holds something a package cannot bring." },
  BORGO_E9014: { where: "build", meaning: "A page of a package and a page of the app, or of another package, answer the same address." },
  BORGO_E9015: { where: "build", meaning: "style.css imports Tailwind and packages.ts does not list the tailwind package." },
  BORGO_E9016: { where: "cli", meaning: "`borgo <package> <command>` names a command the package does not have." },
  BORGO_E9017: { where: "boot", meaning: "A package's record at boot is not the record the build checked." },
  BORGO_E9018: { where: "build", meaning: "A layout of the app stands above a package's mount and cannot be put in front of the package's pages." },
  BORGO_E9019: { where: "build", meaning: "A page of a package would take an address a dynamic page of the app, or of another package, also answers." },
  BORGO_E9040: { where: "boot", meaning: "borgo.Under was given a prefix that is not a place for a package." },
  BORGO_E9041: { where: "boot", meaning: "Two packages are mounted at prefixes one inside the other." },
  BORGO_E9042: { where: "boot", meaning: "The name a package gives its Mounter is not a package's name, or the Mounter already has one." },
  BORGO_E9043: { where: "boot", meaning: "A package is mounted twice." },
  BORGO_E9044: { where: "boot", meaning: "A pattern or a handler given to Mounter.Handle is not valid." },
  BORGO_E9045: { where: "boot", meaning: "A package was mounted after borgo.Serve." },
  BORGO_E9046: { where: "boot", meaning: "A name a package gives a job, a cron entry, a command, an export or a readiness check is not valid, or a value it hands over is nil." },
  BORGO_E9047: { where: "cli", meaning: "`./app package <name> <command>` names a package that is not mounted, or a command it does not have." },
  BORGO_E9050: { where: "boot", meaning: "A migration of a package touches a table or an index that is not the package's." },
  BORGO_E9051: { where: "boot", meaning: "The migration sources of a package are not named, or are handed over twice." },
  BORGO_E9052: { where: "cli", meaning: "Two sources of migrations have table prefixes one inside the other." },
  BORGO_E9053: { where: "cli", meaning: "A source of migrations has a name that is not a package's to take." },
  BORGO_E9060: { where: "codegen", meaning: "borgo.Under is given a prefix borgogen cannot read." },
  BORGO_E9061: { where: "codegen", meaning: "borgo.Under is not handed straight to a package's Mount function." },
  BORGO_E9062: { where: "codegen", meaning: "The function a package is mounted by has no //borgo:package directive, or one with a bad name." },
  BORGO_E9063: { where: "codegen", meaning: "The name a package says to its Mounter is not the name of its directive, or is never said." },
  BORGO_E9064: { where: "codegen", meaning: "A pattern a package gives m.Handle cannot be read." },
  BORGO_E9065: { where: "codegen", meaning: "A package is mounted twice in main.go." },
  BORGO_E9066: { where: "codegen", meaning: "An exported function of the app and a mounted package would both be go.<name>." },
  BORGO_E9067: { where: "boot", meaning: "A route, a middleware, an export, a schedule or a readiness check was registered by a Go package that is not the app's and is not a mounted package." },
  BORGO_E9068: { where: "boot", meaning: "What a mounted package registered is not what the build read of it." },
  BORGO_E9069: { where: "boot", meaning: "`borgo.Under`, `borgo.AllowRegistrations` or `borgo.ExpectMounted` was called by code that is not the app's." },
  BORGO_E9070: { where: "boot", meaning: "A route of a package and a route of the app, or of another package, answer the same requests." },
  BORGO_E9071: { where: "boot", meaning: "A mounted package has a name that is not a package's to take." },
  BORGO_E9072: { where: "boot", meaning: "Two mounted packages have table prefixes one inside the other." },
  BORGO_E9073: { where: "codegen", meaning: "A name a package registers is computed, or is not in its shape." },
  BORGO_E9074: { where: "codegen", meaning: "Two packages mounted in main.go have table prefixes one inside the other." },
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
