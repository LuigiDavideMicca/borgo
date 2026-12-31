# Intarsio

Intarsio is borgo's own engine for pages. It writes the HTML of a page in place of `react-dom/server`, faster, and it draws [server pages](client-navigation.md#server-pages): components that run on the server and are never sent to the browser, with `"use client"` components where you want them. It is new in 2.0. `create-borgo` asks a new app whether to use it, and suggests yes; an app that upgrades has it when it asks for it. An app that does not ask is drawn by `react-dom/server`, as in 1.x, and loads nothing of Intarsio.

React stays React: your components, hooks and islands are the same, and in the browser it is React that takes the page over.

## Turn it on

In `package.json`, for everybody who works on the app:

```json
{
  "borgo": { "engine": "intarsio" }
}
```

Or for one command, to try it:

```bash
borgo dev --intarsio
borgo build --intarsio
```

`borgo export` and `borgo check` take the flag too. `borgo start` needs nothing: [it follows its build](#a-start-follows-its-build).

`"engine": "react"` is the default, written out. `"navigation": true`, beside `"engine": "intarsio"`, also turns on [going between server pages without a document](client-navigation.md#going-between-server-pages-without-a-document). There are no other keys, and a word borgo does not know stops the command and says what to write ([BORGO_E2005](errors.md#borgo_e2005)).

The environment variables work as well. The first of these that says something is heard:

1. the flag `--intarsio`, which is `BORGO_ENGINE=2` with `BORGO_SSR=borgo`;
2. the variables `BORGO_ENGINE`, `BORGO_SSR`, `BORGO_SSR_STATIC` and `BORGO_NAVIGATION` ([what each does](deploy.md#environment-reference));
3. `"borgo"` in `package.json`. Its `engine` is heard when neither `BORGO_ENGINE` nor `BORGO_SSR` is set.

`BORGO_ENGINE=2` alone gives Intarsio the pages that export `hydrate = false`, and no others. Only a variable can say that.

`borgo doctor` says which engine draws the pages.

## A start follows its build

`borgo build` writes down which engine it was made with, in `.borgo/engine.json`, and `borgo start` reads it there. So a server needs no flag and no variable, whether it runs the whole app or the render service alone, and [`borgo reload`](deploy.md#a-new-build-without-a-restart) to a build of the other engine works: the old process ends with the engine it had, the new one begins with its own. Take the whole of `.borgo/` with you when you copy a build. The file is not served to browsers.

If a variable of `borgo start` says something else than the build, the start stops and names it ([BORGO_E2006](errors.md#borgo_e2006)): take the variable away, or build again with it. `borgo start --intarsio` is accepted when the build was made with it. A build that asked for nothing leaves no file, and its start listens to the variables, as before.

[`borgo deploy push`](deploy.md#borgo-deploy-push) builds on the server, so a flag you type on your own machine does not reach it. Write the engine in `package.json`: that goes with the app.

### Back to react-dom

To go back for good, take the setting away, or write `"engine": "react"`, and build.

To go back at once, without a build, start the same build with `BORGO_SSR=react`. `react-dom/server` then draws every page, and the start says so in one line. The pages are the same and answer the same. What you lose is what only Intarsio does: its speed, what [`keep()`](api-reference.md#borgo-frameworkkeep) keeps, `cache()` in server components (it calls the function each time), the static segments, and going between server pages without a document. It also holds for the processes of a later `borgo reload`. The other way is refused: a build made for `react-dom` has no files for Intarsio.

## Under borgo dev

`borgo dev` draws with Intarsio when the app asks for it, so the page you work on is the page `borgo start` will send. The error overlay, themes, languages, sites, tenants and permissions work as they do without it, and so does Fast Refresh on a page that hydrates. A server page - one that says `hydrate = false` - is loaded again at each edit, also at one of a `"use client"` component it draws, and what that component held is lost: [what still loads the page](dev-experience.md#fast-refresh). Two things of a build are not in dev, and the terminal says so once when your app uses them:

- a component made with [`keep()`](api-reference.md#borgo-frameworkkeep) is drawn at every request, and never kept;
- going from one server page to another loads a document.

`BORGO_SSR_STATIC` does nothing in dev either.

## The second drawing

In development React warns about mistakes: a missing `key`, `class` for `className`, a field with a `value` and no `onChange`, a `NaN` in a style. Those words are in `react-dom`, and Intarsio has none of them. So when `borgo dev` has sent a page that Intarsio drew, it has the page drawn once more, by `react-dom` and by Intarsio. Both are thrown away. Two things are kept:

- **the warnings of `react-dom`**, in the terminal, with the line of your code when React knows it. Each is said once, until you save a file;
- **the comparison of the two.** They have to be the same. If they are not, the terminal and the overlay say where, with both sides ([BORGO_E4220](errors.md#borgo_e4220)). That is a fault of borgo's: please report it.

This is done in a process of its own, which `borgo dev` starts with the first page, starts again when you save, and ends with the session. It serves nobody and has no port. So the page you look at never waits for it, and nothing it does can reach a page: it shares no variable, no promise and no batch with the server.

**It draws with what the page had.** The server hands it a copy of the request, of what the loaders gave, of the answers to the page's `fetch` calls and of the answers to its questions of permission. A `fetch` gets the answer it had, and is not sent again.

**It adds nothing to what your app does.** Your app is loaded there a second time, so what a module does at its top runs there too, and so does the `preload` of your `bunfig.toml`. In development that is nothing new: `borgo dev` loads every module again each time you save. But this process adds no mail, no request and no write: everything Bun has built in for that is taken away before the first file of your app. A request is not sent, by `fetch`, `node:http`, `undici`, `node-fetch` or `ws`. A file is not written, a connection is not opened, a program is not started, and a SQLite database can only be read.

What borgo cannot hold back there:

- an addon in machine code (`.node`, or an extension of SQLite), such as the engine of some database clients. If yours writes while a page is drawn or a module loads, it writes once more;
- a `fetch` imported from `"bun"` that is given a `proxy` or a `unix` socket of its own, or in an app that changes the proxy variables (`HTTP_PROXY`, `NO_PROXY`) through `import.meta.env` or the `env` of `"bun"`, and the browser that a `WebView` imported from `"bun"` starts, which can then go nowhere.

If your app has one of these and it matters, turn the second drawing off (below).

Some pages have no second drawing. Then you do not see React's warnings for them. `borgo dev` says why, once, and not again after you save a file:

- a loader gives a component something that cannot be copied to another process: a function (the `api` of a loader is one), an object of a class, a promise;
- the page reads the answer of a `fetch` as a stream (`res.body`), cancels it, or does not wait for it;
- the page and its answers are more than 4 MB;
- a component asks there for something the page had not asked for. This is the case when your module keeps an answer from an earlier page: the other process does not have it;
- a component writes, connects or starts something while it is drawn, or calls a server with another client than `fetch`;
- it takes more than six seconds, or it throws there. The terminal says what kind of error it was and not its text, which may hold something of a visitor's.

A component that does one of the last three costs a process. After two, borgo leaves that page alone until you save. If your app cannot be loaded a second time at all, there is no second drawing, and the terminal says so.

Nor is there one for the answer of an action, or for a page that `react-dom` drew in the first place. When many pages are asked for at once, only the newest four wait: the others are left out.

A component may give something else each time and be right: the hour, a random number, a counter. When the two differ, borgo draws each of them again several times. If one of them does not come out the same, the component is the reason, and borgo says nothing.

`BORGO_DEV_COMPARE=0` turns the second drawing off: no warnings of React's for the server's half of a page, no comparison, and no second process. `borgo start` never has one, whatever its environment says.
