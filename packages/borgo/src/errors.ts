// The failures borgo names. A code is stable: BORGO_E#### means the same
// thing in every release of a major, appears in --json reports and in the dev
// overlay, and has a section of docs/errors.md. The words of a message are
// not part of that promise and may get clearer at any time.
export type ErrorEntry = {
  // one line: what went wrong, not how it is worded today
  meaning: string;
  // where it is raised: build, boot, dev, doctor, codegen; handler is a call
  // of a Go handler that was answered with an error
  // front is something the running front could not do, said in its log
  where: "build" | "boot" | "dev" | "doctor" | "codegen" | "cli" | "render" | "handler" | "front";
};

export const ERRORS: Record<string, ErrorEntry> = {
  // 1xxx: what 2.0 removed, or left without effect
  BORGO_E1001: { where: "codegen", meaning: "A Go file calls borgo.WriteJSON, which 2.0 removed." },
  BORGO_E1002: { where: "cli", meaning: "`borgo start` was given --front-only, which 2.0 removed." },
  BORGO_E1003: { where: "build", meaning: "The app has both style.scss and a style.css that imports Tailwind." },
  BORGO_E1004: { where: "build", meaning: "style.css is the app's only stylesheet and its first import is not Tailwind's." },
  BORGO_E1005: { where: "cli", meaning: "A command was given --tailwind, which decides nothing since 2.0." },
  // 2xxx: a boot refused, for the environment or for what the app's Go asks of it
  BORGO_E2001: { where: "boot", meaning: "The app uses sessions and SESSION_SECRET is not set." },
  BORGO_E2002: { where: "boot", meaning: "A variable env.ts declares is missing or not valid." },
  BORGO_E2003: { where: "boot", meaning: "env.ts declares a variable in a way it cannot be declared." },
  BORGO_E2004: { where: "boot", meaning: "BORGO_SSR is set to a value that names no renderer." },
  BORGO_E2101: { where: "boot", meaning: "borgo.Keep was given a pattern that names no topic a history can be kept for." },
  BORGO_E2102: { where: "boot", meaning: "borgo.Keep, or a hub's Keep, was given options outside what can be kept." },
  BORGO_E2103: { where: "boot", meaning: "borgo.Keep, or a hub's Keep, was called twice for the same thing, or after serving began." },
  BORGO_E2104: { where: "boot", meaning: "BORGO_REALTIME_KEEP_BYTES, BORGO_REALTIME_KEEP_TOPICS or BORGO_REALTIME_KEEP_READERS is not a whole number." },
  BORGO_E2105: { where: "boot", meaning: "BORGO_REALTIME_BUS_KEY is set and shorter than 32 bytes." },
  BORGO_E2106: { where: "boot", meaning: "borgo.ReaderKey was called twice, or after serving began." },
  // 3xxx: what the front refused. 30xx: a request the CSRF check refused, explained under borgo dev
  BORGO_E3001: { where: "dev", meaning: "A form was posted to an /api route by a page of another origin." },
  BORGO_E3002: { where: "dev", meaning: "A request with a session carries no borgo_csrf cookie." },
  BORGO_E3003: { where: "dev", meaning: "A request carries two borgo_csrf cookies that disagree." },
  BORGO_E3004: { where: "dev", meaning: "A form was posted straight to an /api route." },
  BORGO_E3005: { where: "dev", meaning: "A request to /api that changes something has no X-CSRF-Token header." },
  BORGO_E3006: { where: "dev", meaning: "The X-CSRF-Token header does not match the borgo_csrf cookie." },
  BORGO_E3007: { where: "dev", meaning: "A page's form was posted with no CSRF field." },
  BORGO_E3008: { where: "dev", meaning: "The CSRF field of a page's form does not match the borgo_csrf cookie." },
  BORGO_E3009: { where: "dev", meaning: "A page's form was posted by a page of another origin." },
  // 31xx: the front's own network. 3101 to 3105: a Go handler that asked for its connection and was refused
  BORGO_E3101: { where: "handler", meaning: "A handler asked to take its connection after the response had begun." },
  BORGO_E3102: { where: "handler", meaning: "A handler asked to take the connection of a request whose body it had not read to its end." },
  BORGO_E3103: { where: "handler", meaning: "A handler asked to take its connection while the process held BORGO_MAX_HIJACKED of them." },
  BORGO_E3104: { where: "handler", meaning: "A handler asked to take its connection while its server was shutting down." },
  BORGO_E3105: { where: "handler", meaning: "A handler asked to take its connection while its client address held its share of them." },
  // 3110 to 3119: TLS on the public port
  BORGO_E3110: { where: "boot", meaning: "One of BORGO_TLS_CERT and BORGO_TLS_KEY is set without the other." },
  BORGO_E3111: { where: "boot", meaning: "BORGO_TLS_CERT and BORGO_TLS_KEY cannot be read as a certificate and its private key." },
  BORGO_E3112: { where: "boot", meaning: "The file of BORGO_TLS_KEY is readable by its group or by others." },
  BORGO_E3113: { where: "boot", meaning: "SESSION_SECURE is off while the front serves TLS itself." },
  BORGO_E3114: { where: "front", meaning: "The certificate files changed and do not load: the certificate in memory is kept." },
  BORGO_E3120: { where: "boot", meaning: "BORGO_LINK_DIR cannot be used: not a directory both halves can name, or not on this system." },
  BORGO_E3121: { where: "boot", meaning: "The directory of BORGO_LINK_DIR is writable by its group or by others." },
  BORGO_E3122: { where: "boot", meaning: "A socket of the link has a path longer than a socket address holds." },
  BORGO_E3123: { where: "boot", meaning: "A socket of the link cannot be bound: another process serves it, or something that is no socket is in its place." },
  BORGO_E3124: { where: "boot", meaning: "The file of BORGO_INTERNAL_KEY_FILE holds no usable key." },
  BORGO_E3125: { where: "front", meaning: "A socket of the link was answered by a process of another user: nothing was sent on it." },
  BORGO_E3130: { where: "boot", meaning: "LISTEN_FDS cannot be used: not a number, more than one socket, or not on this system." },
  BORGO_E3131: { where: "boot", meaning: "LISTEN_FDS is set for another process: the socket is not this one's." },
  BORGO_E3132: { where: "boot", meaning: "The descriptor systemd is said to have handed over is not a listening tcp socket." },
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
  BORGO_E4100: { where: "build", meaning: "runtime.remote of images.ts is not a list of addresses pictures may be fetched from." },
  BORGO_E4101: { where: "render", meaning: "An <Image> names a picture of another site that runtime.remote of images.ts does not list." },
  BORGO_E4110: { where: "render", meaning: "The images of a sitemap entry are not what the image extension takes." },
  BORGO_E4111: { where: "render", meaning: "A video of a sitemap entry is not what the video extension takes." },
  BORGO_E4112: { where: "render", meaning: "The news of a sitemap entry is not what the news extension takes." },
  BORGO_E4120: { where: "build", meaning: "A font file cannot be made into the WOFF2 the build serves." },
  BORGO_E4121: { where: "build", meaning: "The subset of a font names no character the font has." },
  BORGO_E4122: { where: "build", meaning: "A font cannot be cut to a subset without the risk of a wrong glyph." },
  BORGO_E4123: { where: "build", meaning: "A font file is not the bytes fonts.lock.json pins for it." },
  BORGO_E4124: { where: "build", meaning: "fonts.lock.json cannot be read." },
  BORGO_E4125: { where: "cli", meaning: "`borgo font add --url` was given an address it does not fetch." },
  BORGO_E4126: { where: "cli", meaning: "What an address given to `borgo font add --url` answered is not a font the build would serve." },
  BORGO_E4140: { where: "build", meaning: "images.ts sets a crop and the app has no sharp, the encoder that cuts an image." },
  BORGO_E4141: { where: "build", meaning: "An animated image has more frames, more pixels over its frames or more seconds than the build makes." },
  BORGO_E4142: { where: "build", meaning: "An image of images/ is animated and the app has no sharp, the encoder that writes an animation." },
  BORGO_E4143: { where: "build", meaning: "The animations of one build are more pixels, over all their frames, than a build makes." },
  BORGO_E4150: { where: "build", meaning: "A \"use client\" module of a server page cannot be made a boundary." },
  BORGO_E4151: { where: "render", meaning: "A server component passed a client component a prop that cannot cross to the browser." },
  BORGO_E4152: { where: "render", meaning: "<OnlyIfDrawn> is drawn by a server component, where it guards nothing." },
  BORGO_E4153: { where: "dev", meaning: "A client component did not draw the server children it was given, and they were sent hidden." },
  BORGO_E4154: { where: "render", meaning: "A page with \"use client\" boundaries was rendered by react-dom/server: its boundaries are rendered anew in the browser, not hydrated." },
  BORGO_E4155: { where: "build", meaning: "A component is a client component of a server page only through a client module that exports it again, and a server module imports it directly too." },
  BORGO_E4156: { where: "build", meaning: "A client component of a server page imports <Island>, which a client component renders directly instead." },
  BORGO_E4157: { where: "build", meaning: "Code for the browser imports borgo-framework/permissions, which asks on the server." },
  // 42xx: borgo's page renderer stepping aside for react-dom/server: a line of the log, never a failed page
  BORGO_E4201: { where: "boot", meaning: "The page renderer is off for this process: every page renders with react-dom/server." },
  BORGO_E4202: { where: "render", meaning: "A page was handed back to react-dom/server: it uses something the page renderer does not take." },
  BORGO_E4203: { where: "render", meaning: "The page renderer met something it does not take after the first bytes of a page were sent." },
  BORGO_E4204: { where: "boot", meaning: "The static-segment transform is off for this process: page modules load as written." },
  // 5xxx: a command that cannot run where it was run
  BORGO_E5001: { where: "cli", meaning: "`borgo upgrade` was run outside the root of a borgo app." },
  BORGO_E5002: { where: "cli", meaning: "`borgo audit` was run outside the root of a borgo app, or was given an environment file it cannot read." },
  BORGO_E5003: { where: "cli", meaning: "`borgo audit --accept` names no finding of the app or gives no reason, or borgo-audit.json cannot be read." },
  BORGO_E5005: { where: "cli", meaning: "`borgo audit <path>` was given a path that is, or passes through, a link." },
  BORGO_E5004: { where: "cli", meaning: "A file given to `borgo openapi diff` is not an OpenAPI 3.x document it can read." },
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
  BORGO_E6022: { where: "doctor", meaning: "A folder of pages/ is named (@name): a slot since 2.0." },
  BORGO_E6023: { where: "doctor", meaning: "A page or a layout exports guard: run before its loaders since 2.0." },
  BORGO_E6024: { where: "doctor", meaning: "A package of packages.ts is built for a range of borgo this one is outside of." },
  BORGO_E6025: { where: "doctor", meaning: "Packages write types under .borgo/packages/ and tsconfig.json does not include them." },
  BORGO_E6026: { where: "doctor", meaning: "The page renderer was asked for and would step aside: a react it was not compared on, or no parser for this platform." },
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
  BORGO_E7010: { where: "codegen", meaning: "The permit= or on= of a //borgo:route directive does not name an action, or what it is on." },
  BORGO_E7011: { where: "codegen", meaning: "The function an app decides permissions with is missing, written twice, or of another shape." },
  BORGO_E7012: { where: "codegen", meaning: "An action is not declared as a package-level variable with a name of its own." },
  // 8xxx: a borgo deploy push that was refused, or did not go through
  BORGO_E8001: { where: "cli", meaning: "`borgo deploy push` was run in a folder that is not in a git repository, or has no commit." },
  BORGO_E8002: { where: "cli", meaning: "`borgo deploy push` was run on a tree with uncommitted changes." },
  BORGO_E8003: { where: "cli", meaning: "A host, a path or a name given to `borgo deploy push` is not one it puts into a remote command." },
  BORGO_E8004: { where: "cli", meaning: "The app has no compose file or no Dockerfile for `borgo deploy push` to build with." },
  BORGO_E8005: { where: "cli", meaning: "The key of the host of a push is not known to this machine, or is not the one known." },
  BORGO_E8006: { where: "cli", meaning: "ssh could not reach the host of a push, or sign in to it without a password." },
  BORGO_E8007: { where: "cli", meaning: "The host of a push has no docker, no docker compose, or one too old for a preview." },
  BORGO_E8008: { where: "cli", meaning: "Another push to the same folder of the host holds the lock." },
  BORGO_E8009: { where: "cli", meaning: "The release of a push did not come up healthy." },
  BORGO_E8010: { where: "cli", meaning: "A file of the app cannot be put into the archive a push sends." },
  BORGO_E8011: { where: "cli", meaning: "`borgo deploy push --rollback` found no release to go back to." },
  BORGO_E8012: { where: "cli", meaning: "A step of a push failed on the host before anything running was changed." },
  BORGO_E8013: { where: "cli", meaning: "The connection to the host ended during a step of a push, and what the step left is not known." },
  BORGO_E8014: { where: "cli", meaning: "A file a push would upload holds what reads as a secret." },
  BORGO_E8015: { where: "cli", meaning: "A preview would share a volume, a folder, a name or a file of secrets with the site, or its environment file is missing." },
  BORGO_E8016: { where: "cli", meaning: "The compose file mounts a folder beside itself for writing, which a release folder would lose." },
  BORGO_E8017: { where: "cli", meaning: "The folder of a push already holds a deployment this command did not make." },
  BORGO_E8018: { where: "cli", meaning: "The lock of a running push was removed under it." },
  BORGO_E8019: { where: "cli", meaning: "The ssh or the git of this machine, which a push runs, could not be started." },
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
  BORGO_E9020: { where: "build", meaning: "A page or a layout of a package exports a csp that adds what the package's record does not declare." },
  BORGO_E9021: { where: "build", meaning: "Two bundler plugins of the app's packages declare the same kind of file." },
  BORGO_E9022: { where: "build", meaning: "The root of a package is not a folder of its own, or what the package names of its files is outside it." },
  BORGO_E9023: { where: "build", meaning: "Something a package adds holds a character that is not shown as it is: a control, a change of text direction, or one with no width." },
  BORGO_E9040: { where: "boot", meaning: "borgo.Under was given a prefix that is not a place for a package." },
  BORGO_E9041: { where: "boot", meaning: "Two packages are mounted at prefixes one inside the other." },
  BORGO_E9042: { where: "boot", meaning: "The name a package gives its Mounter is not a package's name, or the Mounter already has one." },
  BORGO_E9043: { where: "boot", meaning: "A package is mounted twice." },
  BORGO_E9044: { where: "boot", meaning: "A pattern or a handler given to Mounter.Handle is not valid." },
  BORGO_E9045: { where: "boot", meaning: "A package was mounted after borgo.Serve." },
  BORGO_E9046: { where: "boot", meaning: "A name a package gives a job, a cron entry, a command, an export or a readiness check is not valid, or a value it hands over is nil." },
  BORGO_E9047: { where: "cli", meaning: "`./app package <name> <command>` names a package that is not mounted, or a command it does not have." },
  BORGO_E9050: { where: "boot", meaning: "A migration of a package names a table, an index or a constraint that is not the package's." },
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
  BORGO_E9075: { where: "codegen", meaning: "A mounted package hands its Mounter migrations the build cannot read, or ones migrate would refuse." },
  BORGO_E9076: { where: "boot", meaning: "A migration of a package holds something that is not of the grammar of a package's migrations." },
  BORGO_E9077: { where: "boot", meaning: "The migrations a package hands over at run time are not the files the build read." },
  BORGO_E9078: { where: "boot", meaning: "A pending migration is of a class the app's gate refuses, and no line above the statement acknowledges it." },
  BORGO_E9079: { where: "boot", meaning: "Postgres reads more than one command in what the migration runner read as one statement, and refused it." },
  BORGO_E9080: { where: "boot", meaning: "A migration for Postgres holds COPY .. FROM STDIN, whose rows no migration runner sends." },
  BORGO_E9081: { where: "boot", meaning: "A migration ends inside a /* comment that is never closed." },
  BORGO_E9082: { where: "boot", meaning: "Under a gate, SQLite did in one statement of a migration what a statement of that kind does not do, and the file was refused." },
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
