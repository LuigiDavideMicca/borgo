# In a monorepo

A borgo app is one folder: `package.json`, `go.mod`, `pages/` and `api/` side by side, and every `borgo` command runs from it. In a monorepo that folder is a member of the workspace, and nothing of the app changes. This page is what is different around it: where the packages are installed, how an app uses TypeScript and Go written beside it, and what `borgo dev` sees of them.

```
acme/
  package.json          the workspace
  bun.lock              one, here
  apps/
    web/                a borgo app: package.json, go.mod, pages/, api/
    admin/              another
  packages/
    ui/                 TypeScript the apps share
    greet/              Go the apps share
```

## The workspace and the app

The root names its members, and nothing else is needed there:

```json
{
  "name": "acme",
  "private": true,
  "workspaces": ["apps/*", "packages/*"]
}
```

The app is made inside `apps/`, without an install and a repository of its own, since both are the root's:

```bash
cd apps
bunx create-borgo@latest web --template minimal --no-install --no-git
cd ..
bun install
cd apps/web
go mod tidy
```

From then on a script of one app runs from the root, by the name in its `package.json`, or from the app's folder as in any other app:

```bash
bun run --filter web dev
bun run --filter web build
```

`borgo` itself is run in the app's folder: `bunx borgo doctor` there finds what is installed for the app, in its own `node_modules` or in the root's.

Two apps in dev at once need ports of their own. Each takes two, the public one and the api's, which are 3000 and 3501 unless `PORT` and `API_PORT` say otherwise:

```bash
PORT=3010 API_PORT=3511 bun run --filter admin dev
```

## TypeScript the apps share

A package exports its source; there is no build step to run first, in dev or for production:

```json
{
  "name": "@acme/ui",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "peerDependencies": { "react": "^19.3.1" },
  "devDependencies": { "@types/react": "^19.3.4", "react": "^19.3.1" }
}
```

React is a peer: a package with a version of its own puts two Reacts on a page, and hooks fail. The app asks for the package from its own folder:

```bash
bun add "@acme/ui@workspace:*"
```

and imports it as it imports any other, `import { Badge } from "@acme/ui"`. `tsc` checks the package through the app's import, with the app's `tsconfig.json`. A folder that holds the app itself, the workspace's root taken as a package, is not watched: what the app's build writes is in it.

Since 2.0, **a save in such a package is a save of the app's source** under `borgo dev`: the packages of the workspace the app's `package.json` names, and the ones those name, are watched, and a page that is open takes the edit [in place](dev-experience.md) as it takes one of its own components. What is watched is code, styles, JSON, SVG and Markdown; what is installed from a registry is not, and neither is a folder whose name starts with a dot.

With [Tailwind](dev-experience.md#styling), classes are looked for in the app's folder. The package's are named in the app's `style.css`, or its components are drawn without them:

```css
@import "tailwindcss";
@source "../../packages/ui/src";
```

## Go the apps share

Each app is a Go module, and a shared package is one more. In its folder:

```bash
go mod init acme.dev/greet
```

The app names it, and where it is. In the app's folder:

```bash
go mod edit -require=acme.dev/greet@v0.0.0 -replace=acme.dev/greet=../../packages/greet
go mod tidy
```

`import "acme.dev/greet"` then works in `api/`, in dev and in a build. A `go.work` at the root does too, and an editor open on the whole repository may want one, but `go mod tidy` does not read it: for a module that is published nowhere it looks on the network and fails. With the `replace` both work.

`borgo dev` watches the Go of the app and not that of the modules beside it: after an edit in `packages/greet`, save any file of `api/` and the api is built again, with the change.

## Deploying one app

The build is the app's: `bun run --filter web build` leaves `dist/` and `public/assets/` in `apps/web`, and `borgo start` runs there. It imports the shared packages from where they are, so what goes to a server is the repository's folder with its install, and not `apps/web` alone.

The same holds for the `Dockerfile` the templates write. It is for an app that is a repository: its context is the app's folder, where a monorepo has neither the lockfile nor the packages. Here the context is the root, and the image needs the root's `package.json` and `bun.lock`, the members the app uses and the app, each at its place, with `apps/web` as the directory of the install's last step, the build and the start.

## Limits

- `borgo audit` reads `bun.lock` in the app's folder. In a workspace there is none, and it goes by the ranges of the app's `package.json`: the lowest version each one takes.
- A new package in the app's `package.json` is watched from the save of that file on; one linked by hand into `node_modules`, and named in no `package.json`, is not.
