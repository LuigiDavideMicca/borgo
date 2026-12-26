# packages-extra

The app of `e2e/dev-packages.e2e.ts`: two packages of its own folder, listed
in `packages.ts`. `notes/` mounts its pages under `/team/notes` in a layout
of the package's own, behind the guard of `pages/team/_layout.tsx`; a bundler
plugin of the package compiles a module for the browser alone; a dev panel is
added to the bar of the dev tools. `kept/` mounts one page at `/kept`, inside
the app's layout, that the page cache keeps. The spec copies the folder into
`examples/tasks/`, builds it, starts it, exports it and runs `borgo dev` on it.
