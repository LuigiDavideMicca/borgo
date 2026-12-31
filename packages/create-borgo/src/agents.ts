// AGENTS.md: what a coding agent reads before it writes in a borgo app. A
// model has seen very little borgo and a great deal of other React
// frameworks, so without this file it writes those. The part between the two
// markers is borgo's: it is the same in every app of one version, and an
// upgrade rewrites it in place (replaceManagedBlock). What a team writes
// outside the markers is theirs and is never touched.
export const AGENTS_BEGIN = "<!-- borgo:agents:begin -->";
export const AGENTS_END = "<!-- borgo:agents:end -->";

const BLOCK = `
<!-- This block is managed by borgo: an upgrade rewrites everything between the two markers. Write your own notes outside them. -->

## What borgo is

A full-stack React framework in two processes that one command runs together.
A Go binary answers the public port: it serves the files, the API routes, sessions and security headers.
A Bun process behind it, on loopback, renders the pages: React, server-rendered, from \`pages/\`.
The API is written in Go, in \`api/*.go\`, or in TypeScript, in \`api/*.ts\`: one table of routes, one set of checks, one typed client.
\`borgogen\` reads the Go handlers and writes their types to \`.borgo/api-types.d.ts\`, so a call from a page is typed end to end.
Which engine draws the pages is in \`package.json\`: \`"borgo": { "engine": "intarsio" }\` is borgo's own, \`"react"\` or nothing is \`react-dom/server\`. Look before you write a page.
A server page, \`hydrate = false\`, gets its data in the components that draw it, with \`useApi()\`, or in a \`loader\`; a page that hydrates gets it in a \`loader\` alone. A form post goes to an \`action\`.
Pages ship JavaScript only when they need it: \`hydrate = false\` ships none but that of its \`"use client"\` components (Intarsio) and of its islands.
Everything is self-hosted: \`borgo build\` makes \`dist/\` and \`public/assets/\`, \`borgo start\` serves them. No Node, no platform.

## Read the docs of the installed version first

The documentation that matches the installed version is on disk: \`node_modules/borgo-framework/docs/\`, one Markdown file per topic, \`README.md\` as the index.
\`bunx borgo docs\` prints that path and lists the pages; \`bunx borgo docs <words>\` finds the headings that match.
Read the page for what you are about to write before writing it. Do not answer from memory of another framework, or of another version of this one.

## Where things go

- \`pages/\` - one file per address: \`pages/tasks/[id].tsx\` is \`/tasks/:id\`. \`_layout.tsx\` wraps its folder, \`_404.tsx\` and \`_500.tsx\` are the error pages, any other file starting with \`_\` is not routed.
- \`api/*.go\` - the Go handlers. \`main.go\` imports \`api\` and calls \`borgo.Serve()\`.
- \`api/*.ts\` - routes written in TypeScript with \`route()\` from \`borgo-framework/server\`. Go is the default: use these where the user asks for them, or where the app has them already.
- \`components/\` - where a file begins with \`"use client"\`, its components answer in the browser, inside a page with \`hydrate = false\`. With Intarsio alone: read \`intarsio.md\`.
- \`islands/\` - components that hydrate alone inside a page that ships no JavaScript: \`<Island name="Counter" />\`.
- \`middleware.ts\` - a guard for pages, with a \`matcher\`; \`api/middleware.go\` - a guard in the Go front, for pages and API alike.
- \`env.ts\` - the app's environment, declared and typed. \`.borgo/\` - generated: never edit it by hand.

## What is different here

- **An API route is a Go function with a comment above it.** Write the handler in \`api/\`, with the comment \`//borgo:route GET /api/tasks/{id}\` on the line above it, and answer with \`borgo.JSON(w, status, value)\`: the Go type of \`value\` becomes the TypeScript type of the response. Read a JSON body with \`borgo.Bind\`. A route in TypeScript is an exported \`route("GET /api/tasks/{id}", { handler })\` in a file of \`api/\`, read from its source, so its method and path are written out; read \`typed-bridge.md\` first. There is no \`app/api/.../route.ts\` whose folder is the address, no handler exported from a page, no server function.
- **In a server page a component asks for its own data.** \`const api = useApi()\` on its first line, before any \`await\`, then \`await api("GET /api/tasks")\`, in an \`async\` component of a page that exports \`hydrate = false\`. It reads only. The imported \`api\` is the browser's and throws on the server.
- **A \`loader\` is for what is needed before the first byte**: the address (\`params\` are given to the loader, not to the page), a redirect, a 404, and all the data of a page that hydrates. \`export async function loader({ params, api, session }: LoaderContext)\` returns the page's props.
- **A form posts to an \`action\`.** \`<form method="post">\` with \`<CsrfField />\` inside it, and \`export async function action({ request, api }: ActionContext)\` in the same page. A form without \`<CsrfField />\` is refused with \`403\`.
- **Call the API with \`api()\`, the typed bridge.** \`await api("GET /api/tasks/{id}", { params: { id } })\`: the key is the method and the pattern exactly as the Go comment has them, and the result is typed. In a loader or an action use the \`api\` of the context; in the browser import \`api\` from \`borgo-framework\`. For a request that is not a typed route use \`apiFetch\`, never a bare \`fetch\` with \`POST\`, \`PUT\`, \`PATCH\` or \`DELETE\`: it carries the CSRF token.
- **After a change in \`api/\`, the types are generated again**: \`borgo dev\` does it on save, \`bun run typecheck\` does it before checking. A type error in a \`.tsx\` file may have its cause in a \`.go\` file.
- **Page exports are the configuration.** \`head\`, \`hydrate\`, \`revalidate\`, \`tags\`, \`prerender\`, \`prerenderPaths\`, \`csp\`, \`card\`, \`scripts\`: constants or functions exported by the page file. There is no config object per route.
- **Sessions, passwords, CSRF, rate limits, uploads, WebSockets, server-sent events, jobs, cron and migrations are in the Go module.** Look there, and in the docs, before adding a library.
- **Links are plain \`<a href>\`.** The client runtime turns them into navigations; \`href()\` builds a typed address.

## Commands

- \`bun run dev\` - the app with file watching and fast refresh. It prints what each rebuild took.
- \`bun run typecheck\` - generates the API types again, then \`tsc\`. Run it after every change.
- \`bun run build\`, then \`bun run start\` - the production build, and the app served from it.
- \`bunx borgo routes\` - every page and API route, how each is served, what guards it, what it ships. \`--json\` for a report to read.
- \`bunx borgo doctor\` - the environment: toolchain, ports, generated types. \`--json\` too.
- \`bunx borgo check\` - a production build read as a crawler and a phone read it: broken links, missing metadata, pages wider than the screen.
- \`bunx borgo audit\` - the app's files read for the security mistakes borgo knows by name: a protection switched off, a secret committed or in the bundle, a policy written wide. Exit 1 on a finding, 2 when it could not run. \`--json\` too. To look at a project you do not trust, run \`borgo audit <path>\` from another folder: it is then read as text and nothing is started. Started inside a folder, the folder is trusted - bun has already loaded its bunfig.toml and .env.
- \`bunx borgo openapi diff <old.json>\` - the API's document compared with an earlier one, for a client written against that one. Exit 1 on a breaking change or one it could not judge, 2 if it could not compare.
- \`go build ./... && go vet ./...\` - the Go side alone.

## Before you say it is done

1. \`bun run typecheck\` passes.
2. \`bun run build\` passes: it refuses what \`dev\` lets through.
3. \`bunx borgo routes\` shows the page or the route you added, served and guarded the way you meant.
`;

export function managedBlock(): string {
  return `${AGENTS_BEGIN}${BLOCK}${AGENTS_END}`;
}

export function agentsFile(name: string): string {
  return `# ${name}\n\nNotes for coding agents working in this repository. Your own rules go below the managed block.\n\n${managedBlock()}\n`;
}

// the file with the managed block replaced, or null when it has no block to
// replace: the markers are missing, doubled or out of order
export function replaceManagedBlock(file: string, block: string): string | null {
  const begin = file.indexOf(AGENTS_BEGIN);
  const end = file.indexOf(AGENTS_END);
  if (begin < 0 || end < begin) return null;
  if (file.indexOf(AGENTS_BEGIN, begin + 1) >= 0 || file.indexOf(AGENTS_END, end + 1) >= 0) return null;
  return file.slice(0, begin) + block + file.slice(end + AGENTS_END.length);
}
