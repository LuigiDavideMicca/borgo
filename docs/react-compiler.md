# React Compiler

New in 2.0, and provisional. [React Compiler](https://react.dev/learn/react-compiler) rewrites a component so that it keeps what it made the last time, and makes again only what changed. In borgo it is off, and you turn it on for the functions you name. An app that does not ask for it builds what it built before, byte for byte, and loads nothing of it.

## When it helps

It helps one kind of component: the one that **holds state above a long list**. A letter typed in a field beside the list draws every row again, and the rows did not change.

A page with a table of 1,000 rows, 4,000 components in all, a note field, a filter, and rows you can select. Headless Chromium, its CPU slowed four times, 20 rounds with the variants by turns, medians with the lowest and the highest in brackets, on a machine that was doing other work:

| | As written | Chosen: the parent and its hook compiled, the rows in `memo` | Every component compiled | By hand: `memo` on the row, one `useMemo` |
|---|---|---|---|---|
| Typing 8 letters in the note, work of the main thread | 1741 ms [1607-3035] | 372 ms [334-598] | 399 ms [333-607] | 447 ms [388-559] |
| Its slowest letter, until the screen shows it | 248 ms [216-568] | 44 ms [32-96] | 56 ms [40-104] | 64 ms [48-88] |
| Selecting 4 rows, work of the main thread | 870 ms [782-2053] | 245 ms [200-333] | 264 ms [230-340] | 254 ms [221-313] |
| Filtering, 4 letters | 379 ms [329-614] | 248 ms [202-397] | 260 ms [229-424] | 256 ms [221-389] |
| Hydration | 841 ms [773-1606] | 856 ms [765-2079] | 841 ms [772-1370] | 835 ms [766-1323] |
| The page's own script, minified | 2,404 bytes | 4,042 bytes | 5,816 bytes | 2,429 bytes |
| The same, gzipped | 1,173 bytes | 1,950 bytes | 2,512 bytes | 1,197 bytes |

Two things to read in it:

- Compiling everything is no faster than compiling the few that matter, and adds 1,339 gzipped bytes instead of 777. That is why borgo asks for names.
- `memo` and a `useMemo` written by hand do as well here, for 24 bytes. If you know where to put them, put them. The compiler is for the component where you do not, or where the next edit would break them.

## When it does not

- **A form, a menu, a counter**: little is drawn, so there is little to save. A form of eight fields: 232 ms [179-310] of work for 8 letters as written, 219 ms [187-270] compiled, which is no difference, for 407 gzipped bytes more.
- **The first load.** Hydration was the same with it and without. It does not make a page appear sooner, and it adds bytes.
- **The server.** Pages are drawn there once and nothing is kept between two, so borgo never compiles what the server runs. The markup is the same.
- **A page that ships no JavaScript.** There is nothing to compile.

## Turning it on

```sh
bun add -d oxc-transform-react@0.164.0
bunx borgo compiler
```

The first is the compiler, a dev dependency of your app: borgo does not carry it. The second reads your source and prints which components it would name, and why. It writes nothing. `bunx borgo compiler --write` puts them in `react-compiler.json`, beside what is there: it never takes a name out.

```json
{
  "compile": {
    "lib/table.tsx": ["Table"],
    "lib/use-sort.ts": ["useSort"]
  },
  "memo": {
    "lib/table.tsx": ["Row"]
  }
}
```

- `compile`: components and hooks the compiler rewrites. Name the parent that holds the state, and the hooks of yours it calls.
- `memo`: components borgo wraps in React's `memo`. Name the rows. Compiled, each row would carry a cache of its own; in `memo` it costs nothing until its props change. `memo` alone does not need the package.

A file is its path from the app's root; `../packages/ui/table.tsx` and `node_modules/ui/table.tsx` work too, for a `.ts` or `.tsx` file. A name is a function at the top of the file, written as a declaration or as `const Row = () => ...`, inside `memo()` or `forwardRef()` or not. A default export without a name is `"default"`.

Once the file is there, even as `{}`, the marks of React Compiler count in your app's own source: a function that begins with `"use memo"` is compiled without being named, and one that begins with `"use no memo"` never is.

The selection is a file of data and not a key of `client.config.ts` for two reasons: a command writes it, and what `client.config.ts` holds is about `client/` and the islands and leaves pages alone.

`borgo build` says how many functions it compiled. Measure your page before and after: the command reads your code, and cannot see how long your lists are.

## Where it works

Pages that hydrate and their layouts, islands in React, the `"use client"` components of server pages under `BORGO_ENGINE=2`, and every module of the app these import. In `borgo dev` too, where an edit keeps the state of the page as always, and saving `react-compiler.json` builds again.

It adds time to a build: 25 ms to the build of the page above, 38 ms to each rebuild of `borgo dev`, most of it to load the compiler.

## Limits

- **Not everything can be compiled.** A component that reads a ref while it draws, or has a `try` with a `finally` and no `catch`, stays as you wrote it, and works as before. The build says which, on which line, and why: [`BORGO_E4172`](errors.md#borgo_e4172).
- **It trusts the rules of React.** A component that changes its props, or reads something that changes and is not state, can show an old value once compiled. Take its name out, or write `"use no memo"`.
- **`memo` compares props one by one.** A row that is given a new function or object each time, `onPick={() => pick(id)}`, is drawn each time. `borgo compiler` says so and does not propose it.
- **Renaming a function** in your code asks for the new name in the file. `borgo build` stops and says it ([`BORGO_E4171`](errors.md#borgo_e4171)); `borgo dev` says it and goes on.
- **Line numbers.** The source map of a compiled file shows the compiled text, and so does the error overlay.
- **`client/` is not compiled**: [client entries](client-entries.md) have plugins of their own.
- **Pages of [packages](packages.md)** are not proposed by the command. You can name them by path.
- **The compiler is young.** `oxc-transform-react` is the port of React Compiler that Vite's React plugin offers, and its authors call it experimental. borgo takes the 0.164 it was tested with and no other minor, until a borgo release says so.
