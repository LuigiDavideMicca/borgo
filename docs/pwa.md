# PWA

A borgo app installed: with an icon and a window of its own on a desk, on the Home Screen of a phone, and with its own assets served from the machine it is on. A `pwa.ts` at the root of the app says what the installed app is; `borgo build` and `borgo dev` write the manifest and the head's tags from it, and check what it names. New in 1.6 - an app that has a `public/manifest.webmanifest` of its own and no `pwa.ts` is built and served as it was ([below](#a-manifest-written-by-hand)).

## Set it up

```bash
bunx borgo pwa init
```

That writes two files: **`pwa.ts`**, to fill in, and **`public/sw.js`**, a working service worker [described below](#what-the-generated-worker-does). Add the icons to `public/`, name them in `pwa.ts`, and call two functions in a component that runs in the browser:

```tsx
// components/Pwa.tsx
"use client";
import { useEffect } from "react";
import { registerServiceWorker, useLaunch } from "borgo-framework";

export function Pwa() {
  useLaunch();
  useEffect(() => registerServiceWorker(), []);
  return null;
}
```

```tsx no-check
// pages/_layout.tsx
import type { ReactNode } from "react";
import { Pwa } from "@/components/Pwa";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <div className="app">
      <Pwa />
      {children}
    </div>
  );
}
```

In the root layout it is on every page, and brings [React, about 66 kB](client-navigation.md#use-client-in-a-server-page), to those that have nothing else live. Where that is too much, draw `<Pwa />` only on pages that are live already: a worker registered from one page serves the whole site, and on the others [a launch](#a-launch-into-the-open-window) loads its address.

In an app without [Intarsio](intarsio.md), where the layouts hydrate with their pages, the two calls may stand in the root layout itself, as in 1.x.

## pwa.ts

```ts
import { definePwa, href } from "borgo-framework";

export const pwa = definePwa({
  // on both
  name: "Notes on a desk",
  shortName: "Notes",
  icons: ["/icon-192.png", "/icon-512.png", "/logo.svg"],
  maskable: "/icon-maskable-512.png",
  themeColor: { light: "#7fb9d6", dark: "#0f1430" },
  background: "#f6efe1",
  shortcuts: [{ name: "New note", url: href("/notes/new"), icon: "/shortcut-new.png" }],
  share: "/share",

  // what only a computer reads
  desk: {
    titleBar: true,
    protocols: { "web+notes": "/open" },
  },

  // what only a phone reads
  phone: {
    orientation: "portrait",
    statusBar: "black-translucent",
    splash: "/logo.svg",
  },
});
```

| Option | What it is |
| --- | --- |
| `name`, `shortName`, `description`, `lang`, `categories` | The app's name and words. `shortName` is what stands under the icon: 12 characters or so |
| `start` | The page the app opens at, `/` when absent |
| `id` | What a browser tells this app from another by: `start` when absent. Change it and an app already installed is another app, so an app that will ever move its `start` sets it now |
| `icons` | Files of `public/`, PNG or SVG. Their sizes are read from the files. Chrome asks for a PNG of 192 px and one of 512 |
| `maskable` | The icon Android cuts to its own shape: a picture that fills its square, at least 192 px, with what matters in the middle 80% |
| `themeColor` | The colour around the page, `#rrggbb`, or one for each scheme. With a [`theme.ts`](theme.md) it follows the theme the visitor chose |
| `background` | The colour of the first screen, before the page is drawn |
| `shortcuts` | The menu of the icon - a right click on a desk, a long press on Android: `{ name, url, shortName?, description?, icon? }`, an icon of 96 px or more |
| `share` | The page that receives what another app shares, as `?title=&text=&url=`. Installed apps on Android and on Chrome's desktops |
| `desk.titleBar` | [The page drawn up to the top of the window](#the-title-bar) |
| `desk.launch` | What a link or a shortcut does while a window is open: `"focus-existing"` (the default) hands it to that window, `"navigate-existing"` loads it there, `"navigate-new"` opens another |
| `desk.protocols` | [Links of the app's own](#links-of-the-apps-own): `web+` and small letters, and the page that opens them |
| `phone.orientation` | `"any"`, `"natural"`, `"portrait"` or `"landscape"`. Android only |
| `phone.icon` | The Home Screen icon of an iPhone: a PNG of 180 px with no transparency. When absent it is made from `maskable`, where the app has [sharp](images.md) |
| `phone.statusBar` | The bar with the clock on an iPhone: `"default"`, `"black"`, or `"black-translucent"`, which draws the page under it |
| `phone.splash` | The picture in the middle of an iPhone's first screen, on `background`. Made with sharp into one picture for each iPhone since the X and the SE; an iPad starts without one |
| `manifest` | Members of the manifest borgo has no option for, such as `screenshots`, written as they are. One borgo writes is refused |

`shortcuts` and `share` are read on a desk and on a phone, which is why they stand outside both.

**What the build checks.** Every address - `start`, each shortcut, `share`, each protocol - is asked of the app's own routes, and one no page answers fails the build: these are the links that live on somebody's taskbar, where nobody sees them break. [`href`](pages-and-routing.md) makes `tsc` say it first. An icon that is missing, is not a PNG or an SVG, is not a square or is too small fails the build too; one that installs and looks wrong - no 192 or 512, no `maskable`, a transparent iPhone icon - is a line in the build's output.

**What it writes.** `/manifest.webmanifest`, and in the head of every document: the link to it, the theme colours, the iPhone's icon, title, status bar and first screens, [the custom properties below](#the-edges), and a small script under the page's [CSP nonce](security.md) that `useLaunch` and `useInstall` read. A `theme-color` or an `apple-*` tag already in `index.html` stays, and borgo writes no second one. A `<link rel="manifest">` there is refused: it is borgo's.

## On a desk

### The title bar

With `titleBar: true` an installed window on Chrome or Edge has no bar of its own: the page starts at the top and the window's buttons lie over it. The person can turn it off and on from the window, and every other browser keeps its bar, so the page is laid out for both with three custom properties, which are `0px`, `0px` and `100%` wherever there is no such room:

```css
.titlebar {
  position: fixed;
  top: 0;
  left: var(--titlebar-left);
  width: var(--titlebar-width);
  height: var(--titlebar);
  app-region: drag; /* the window is moved by it */
}
.titlebar button {
  app-region: no-drag; /* and what is clicked is not */
}
.page {
  padding-top: calc(var(--titlebar) + var(--safe-top));
}
```

Without an element with `app-region: drag` the window cannot be moved by its top. On a Mac the buttons are on the left, and `--titlebar-left` is their width.

### A launch into the open window

A shortcut, a link of the app's own or a share that comes while a window is open goes to that window. `useLaunch()`, called once, [as above](#set-it-up), takes it through [`navigate()`](client-navigation.md#navigating-from-code): where that needs no document - between pages that hydrate, and between server pages with [`"navigation": true`](client-navigation.md#going-between-server-pages-without-a-document) - a draft, a scroll or a call in progress is not lost to a reload. On a page that does not call it, or has no JavaScript, borgo's head script loads the address whole: a launch is never dropped.

`useLaunch((url) => …)` may send one elsewhere: return the address to go to, `null` to stay, `undefined` for the launch's own.

### Links of the app's own

`protocols: { "web+notes": "/open" }` makes `web+notes:/notes/12` a link that opens this app, after the browser has asked the person. The page receives it whole in `?link=`, written by whoever wrote the link. `openLink` reads it:

```tsx
import { openLink, redirect, type LoaderContext } from "borgo-framework";

export const hydrate = false; // it draws nothing: it only says where to go

export const loader = ({ request }: LoaderContext) => {
  const link = new URL(request.url).searchParams.get("link");
  return redirect(openLink(link, { allow: ["/", "/notes/[id]"] }) ?? "/");
};

export default function Open() {
  return null;
}
```

It answers a path of one of the routes in `allow`, as their files name them, or `null`. `null` is what it answers to another host, `//host` and `/\host`, a backslash, an encoded slash, a `.` or `..` segment, a control character, a user in the address, a fragment that is anything but letters, digits and `. _ ~ = & -`, a character that is not percent-encoded, and more than 2048 characters. The query is dropped. A link that names a host - `web+notes://notes.example/notes/12` - is `null` unless `hosts: ["notes.example"]` has it.

`allow` says which pages a stranger may open, not who may see them: the page's own loader still decides that. A page that acts on being opened does not belong in it.

## On a phone

### The edges

Four custom properties, on every page of an app with a `pwa.ts`: `--safe-top`, `--safe-right`, `--safe-bottom` and `--safe-left`, the room a notch, a rounded corner or the home bar takes, `0px` where there is none. They are 0 everywhere until the page asks to be drawn to the edge, in `index.html`:

```html
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
```

`statusBar: "black-translucent"` needs both: the page is then under the clock, and the build says so when the viewport does not ask.

### An iPhone's first screen

An iPhone shows white while the app starts, unless the page carries a picture of exactly its screen: `splash` makes them. They are read when the app is added to the Home Screen; adding it again is what changes them. Each is a link in the head, some 200 bytes apiece before compression, on every page: leave `splash` out if a white second does not matter.

### Notifications

An iPhone gives web push to an app on the Home Screen and to no tab. borgo sends none: `useInstall` is how the page tells the person to install it first.

## Asking to install

```tsx
"use client";
import { useInstall } from "borgo-framework";

export function Install() {
  const { way, install } = useInstall();
  if (way === "prompt") return <button onClick={() => void install()}>Install</button>;
  if (way === "ios") return <p>In the share menu, choose Add to Home Screen.</p>;
  if (way === "mac") return <p>In the File menu, choose Add to Dock.</p>;
  return null;
}
```

| `way` | When |
| --- | --- |
| `"prompt"` | Chrome or Edge has offered to install the app. `install()` asks, from a click, and says whether the person accepted. The offer comes before the page's script runs: the head script keeps it |
| `"ios"` | An iPhone or an iPad: the share sheet, by hand |
| `"mac"` | Safari 17 or later on a Mac: File, Add to Dock |
| `"installed"` | This is the installed app, or it was installed a moment ago |
| `"none"` | No way, or none offered yet. Also the server's answer, until the component is live |

In a tab of a browser where the app is already installed the answer is `"none"`: the browser makes no offer and does not say why.

## What works where

| | Chrome, Edge (desk) | Chrome (Android) | Safari (Mac) | Safari (iPhone, iPad) | Firefox |
| --- | --- | --- | --- | --- | --- |
| Install | yes, offered | yes, offered | 17, by hand | by hand | Android, by hand |
| Title bar | 105 | - | - | - | - |
| Shortcuts | 96 | 84 | 17.4 | - | - |
| A launch into the open window | 110 | - | - | - | - |
| `web+` links | 96 | - | - | - | - |
| Share target | 89 | 76 | - | - | - |
| Orientation | - | yes | - | - | Android |
| Theme colour | yes | yes | yes | yes | Android |
| First screen | from the manifest | from the manifest | - | `splash` | from the manifest |
| Icon | `icons` | `maskable` | iPhone's icon, or `icons` | `phone.icon` | `icons` |

From [MDN's compatibility data](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest), December 2026. What a browser does not read it ignores: one `pwa.ts` serves them all.

### By hand, in a real window

No automated browser installs an app, so these are looked at once per release that touches them.

On a desk, in Chrome or Edge, over https or on `localhost`:

1. Install from the address bar. The icon and the name are right, in the taskbar and in the window.
2. With `titleBar`: hide the title bar from the window's own button. Nothing lies under the window's buttons, the window is dragged by its top, and every button there still clicks. Then narrow the window.
3. Type a draft, then choose a shortcut from the icon's menu: the same window goes to the page. A page with an unsaved field left by `navigate()` behaves as when a link is clicked.
4. Open a `web+…:` link from another program, with the window open and with it closed. Reload afterwards: the page stays where it is.
5. Change the theme: the bar's colour follows.

On an iPhone, added from the share sheet, and on Android, installed from the browser:

1. The icon fills its shape, with no white disc and no black corner.
2. The first screen has the background and the picture, not white.
3. Nothing is under the clock or the home bar, held upright and on its side.
4. On Android: a long press shows the shortcuts, and the app is in another app's share menu.

## A manifest written by hand

An app without a `pwa.ts` keeps what it has: `public/manifest.webmanifest` is served as it is written, its link is in `index.html`, and borgo adds nothing to the page. `useInstall` and `useLaunch` hear nothing there, since the head script comes with `pwa.ts`.

The two do not live together. With a `pwa.ts`, a `public/manifest.webmanifest` or a `<link rel="manifest">` in `index.html` stops the build: move what the file says into `pwa.ts` and delete it. Keep its `id` - or its `start_url`, if it had none - or the apps already installed are not updated. `borgo pwa init` in an app that has the file writes no `pwa.ts`.

## What the generated worker does

It caches **build output only**: the JavaScript chunks and stylesheet that `borgo build` produced, listed in `/assets/precache.json` together with a `stamp`:

```json
{ "stamp": "1774…", "assets": ["/assets/_404-wntesq1k.js", "/assets/client-1274rfa1.js", "/assets/style-cw1yqzrb.css", "…"] }
```

The list is the build's own emitted names — every `.js` output, hashed, plus the stylesheet under the name it was actually written as, never `style.css`, because `cache.addAll` rejects the whole install on one missing URL, and an install that never completes is a worker that can never replace the one already holding the previous deploy. The stamp is a hash of that content, so it changes exactly when the build output changes — and *does not* change when a rebuild produces identical bytes.

The worker does **not** read that stamp at runtime. It carries its own copy, as the first line of code in the file:

```js
const BUILD = "1774…";
const CACHE = "app-" + BUILD;
```

Every production build writes a copy of `public/sw.js` with that one line rewritten, and the copy, `.borgo/public/sw.js`, is what `/sw.js` answers under `borgo start`, in `borgo export`, behind a mirror and in an image. `public/sw.js` itself is yours and is never written (since 1.6: a build used to stamp it in place, and leave the tree modified). Rewriting the line is the entire mechanism. A service worker reinstalls only when **its own bytes** change: the browser byte-compares the file it fetches against the one it is running, and if they are identical it keeps the old worker and never fires `install` again. A worker that read the stamp from `precache.json` would have fixed bytes, so `install` — the only thing that fills a cache — would run once ever and `activate` — the only thing that prunes — would never run again. Every deploy after the first would be shadowed by the first one's cache, for as long as the site data lives.

So: on install the worker fills `app-<BUILD>` and calls `skipWaiting()`, so it takes over as soon as it is ready rather than waiting for every tab to close; on activate it deletes every other `app-*` cache and claims open tabs; on fetch it answers same-origin `/assets/` requests out of `app-<BUILD>` specifically (never a bare `caches.match`, which searches every cache oldest-first and would answer for a deploy that has not been pruned yet), falling through to the network for everything else.

`sw.js` is served from the site root with `Cache-Control: no-cache`, so a browser re-checks it on every deploy rather than running last week's worker. Its ETag is weak and built from size and mtime, which is exactly the pair a byte-substituted file of equal length under a preserved mtime keeps — so do not rely on the validator to notice an edit that kept the length; the restamped `BUILD` line is what moves the bytes, and it is what the browser's own byte comparison reads.

### If you edit `sw.js`, keep the `BUILD` line

The generated file says so in its own header, and it is the one comment in it that is load-bearing. `borgo build` finds the line by matching `^const BUILD = "…";` exactly, on its own line. Anything else you do to the worker survives a rebuild untouched — but if that line is renamed, reformatted, moved into a template literal or deleted, the match fails, **the build stamps nothing and says nothing about it**, and you are back to the fixed-bytes failure above: the first deploy's cache serves your app forever, and the only cure is every user clearing their site data.

If you want a worker borgo does not manage, that is fine — write one without the line and know that cache invalidation is now yours. What you should not do is edit the line by accident and assume the build would have complained.

## What it deliberately does not cache

**Documents.** Server-rendered pages are dynamic and session-dependent, and they ship `Cache-Control: private, no-store`. A blanket document cache in a service worker is how one user ends up looking at another user's page. If you want an offline experience, cache a dedicated offline page and serve *that* on a failed navigation, rather than caching real pages:

```js
// in sw.js, added to the fetch handler - leave `const BUILD = "…";` alone
if (event.request.mode === "navigate") {
  event.respondWith(fetch(event.request).catch(() => caches.match("/offline.html")));
}
```

**`/api/` responses.** Same reasoning, plus mutations. Cache what your app decides is safe, explicitly, per route.

**`precache.json` itself.** It lives under `/assets/`, so the cache-first rule would otherwise swallow it, and a new worker would then install an old build's asset list out of a stale cache. The generated worker excludes it by path and fetches it `no-store`.

## Registration, and why it refuses in dev

`registerServiceWorker(path = "/sw.js")` no-ops server-side, in browsers without support, and **in development**. That last one is deliberate: a caching worker attached to a dev server will serve you yesterday's chunks while you edit, and you will spend an afternoon convincing yourself that fast refresh is broken. Production builds register normally.

The guard reads `window.__BORGO_DEV__`, which the server writes into the props script — and, on a page with `hydrate = false`, which ships no props script, into the zero-JS dev client it injects in its place. That second write is there for one reason: such a page still runs client components and islands, which is exactly where you would call this, and before it existed the flag was absent there and the call registered a caching worker over a dev session. Every page that can run the call now carries the flag.

If you need to test the worker locally, run a production build: `bun run build && bun run start`.

## Caveats, honestly

- A server of your own that serves `public/` from the disk, in front of borgo, takes `sw.js` and `manifest.webmanifest` from `.borgo/public/`: the one in `public/` has no stamp. The configurations of `borgo deploy init` proxy everything, and need nothing.
- A service worker outlives your deploys. Ship one only if you are prepared to debug it — an app that is wrong for one user, forever, because of a cached worker is a worse failure than a slow first paint. The dev guard is the first line of that defense; the restamped `BUILD` line is the second, and it only defends you while it is still there for the build to find.
- `borgo export` output is plain static files, and a worker works there too — but `precache.json` lists build assets, not exported pages, so an offline-capable static site needs its asset list extended.
- Nothing here makes your app work offline by itself. It makes the shell load instantly and survive a flaky connection. Real offline means deciding what your data layer does without a network, which is your app's design, not the framework's.
