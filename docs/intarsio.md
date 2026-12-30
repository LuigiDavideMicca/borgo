# Intarsio

Intarsio is borgo's own engine for pages. It writes the HTML of a page in place of `react-dom/server`, faster, and it draws [server pages](client-navigation.md#server-pages-borgo_engine2): components that run on the server and are never sent to the browser, with `"use client"` components where you want them. It is new in 2.0 and off until you ask for it. An app that does not ask is drawn by `react-dom/server`, as in 1.x, and loads nothing of Intarsio.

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

`"engine": "react"` is the default, written out. `"navigation": true`, beside `"engine": "intarsio"`, also turns on [going between server pages without a document](client-navigation.md#going-between-server-pages-without-a-document-borgo_navigation1). There are no other keys, and a word borgo does not know stops the command and says what to write ([BORGO_E2005](errors.md#borgo_e2005)).

The environment variables work as well. The first of these that says something is heard:

1. the flag `--intarsio`, which is `BORGO_ENGINE=2` with `BORGO_SSR=borgo`;
2. the variables `BORGO_ENGINE`, `BORGO_SSR`, `BORGO_SSR_STATIC` and `BORGO_NAVIGATION` ([what each does](deploy.md#environment-reference));
3. `"borgo"` in `package.json`. Its `engine` is heard when neither `BORGO_ENGINE` nor `BORGO_SSR` is set.

`BORGO_ENGINE=2` alone gives Intarsio the pages that export `hydrate = false`, and no others. Only a variable can say that.

`borgo doctor` says which engine draws the pages.

## A start follows its build

`borgo build` writes down which engine it was made with, in `.borgo/engine.json`, and `borgo start` reads it there. So a server needs no flag and no variable, whether it runs the whole app or the render service alone, and [`borgo reload`](deploy.md#a-new-build-without-a-restart) to a build of the other engine works: the old process ends with the engine it had, the new one begins with its own. Take the whole of `.borgo/` with you when you copy a build. The file is not served to browsers.

If a variable of `borgo start` says something else than the build, the start stops and names it ([BORGO_E2006](errors.md#borgo_e2006)): take the variable away, or build again with it. `borgo start --intarsio` is accepted when the build was made with it. A build that asked for nothing leaves no file, and its start listens to the variables, as before.

To go back to `react-dom/server`, take the setting away, or write `"engine": "react"`, and build.

## Under borgo dev

`borgo dev` draws with Intarsio when the app asks for it, so the page you work on is the page `borgo start` will send. Fast Refresh, the error overlay, themes, languages, sites, tenants and permissions work as they do without it. Two things of a build are not in dev, and the terminal says so once when your app uses them:

- a component made with [`keep()`](api-reference.md#borgo-frameworkkeep) is drawn at every request, and never kept;
- going from one server page to another loads a document.

`BORGO_SSR_STATIC` does nothing in dev either.

## The second drawing

In development React warns about mistakes: a missing `key`, `class` for `className`, a field with a `value` and no `onChange`, a `NaN` in a style. Those words are in `react-dom`, and Intarsio has none of them. So when `borgo dev` has sent a page that Intarsio drew, `react-dom` draws the same page once more. What it draws is thrown away. Two things are kept:

- **its warnings**, in the terminal, with the line of your code when React knows it. Each is said once in a session, until you save a file;
- **the comparison of the two pages.** They have to be the same. If they are not, the terminal and the overlay say where, with both sides ([BORGO_E4220](errors.md#borgo_e4220)). That is a fault of borgo's: please report it.

The second drawing starts after the page has left, when the server has been quiet for a moment. It follows a `GET` that draws a document, and never the answer of an action. A page that `react-dom` drew in the first place has no second drawing.

It is meant to leave no trace:

- The api and `fetch` are not called again: it is given the answers the page had. This is true for a `POST` too. If it asks for something the page did not ask for, it is stopped, and nothing is said.
- What your components print with `console` is not printed again.
- Its errors are not shown, and one that takes more than five seconds is stopped.

**Your components run more than once for each page in development.** React does the same in the browser with `<StrictMode>`. A component must not change anything while it is drawn. If one writes a file or a database by itself, without `fetch`, it writes again. If one puts a value in a variable of its module, the second drawing puts another there.

If requests of your app share a batch, a call made in the second drawing may be one that another page waits for. While a request is being answered, borgo sends such a call if it is a `GET`, and refuses it with an error that says so if it is not.

A component may give something else each time and be right: the hour, a random number, a counter. When the two pages differ, borgo draws each of them again several times. If one of them does not come out the same, the component is the reason, and borgo says nothing.

`BORGO_DEV_COMPARE=0` turns the second drawing off: no warnings of React's for the server's half of a page, and no comparison.
