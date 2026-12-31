# A web component

A custom element — the browser's own component, with no framework — defined by a [client entry](client-entries.md) and written in a page as any other tag. It suits what must work the same on a page React hydrates and on one that ships no React, and what is handed to another site as one file.

**The element**, in an entry. What it draws goes in its shadow root:

```ts
// client/elements.ts
import { apiFetch } from "borgo-framework/client";

class VoteButton extends HTMLElement {
  #count = 0;
  #button = document.createElement("button");

  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: "open" }).append(this.#button);
    this.#count = Number(this.getAttribute("count") ?? 0);
    this.#button.addEventListener("click", async () => {
      const res = await apiFetch(`/api/votes/${this.getAttribute("for")}`, { method: "POST" });
      if (res.ok) this.#count++;
      this.#draw();
    });
    this.#draw();
  }

  #draw() {
    this.#button.textContent = `${this.getAttribute("label") ?? "votes"} ${this.#count}`;
  }
}

if (!customElements.get("vote-button")) customElements.define("vote-button", VoteButton);
```

[`borgo-framework/client`](client-entries.md#borgo-without-react-borgo-frameworkclient) is what borgo gives code that is not React: `apiFetch` sends the CSRF token with the vote, and brings no React into the entry.

**The page** names the entry and writes the tag. What the element starts from is in its attributes, which the server renders:

```tsx
// pages/post.tsx
export const hydrate = false;
export const scripts = ["elements"];

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "vote-button": React.HTMLAttributes<HTMLElement> & { for: string; count?: number; label?: string };
    }
  }
}

export default function Post({ id, votes }: { id: string; votes: number }) {
  return (
    <article>
      <h1>A post</h1>
      <vote-button for={id} count={votes} label="votes" />
    </article>
  );
}
```

The `declare module` is for `tsc` alone: React 19 renders an unknown tag as it is written, attributes included.

What holds, and is run in a browser by the framework's own tests:

- **It renders on a page React hydrates, and stays through React's renders.** React owns the tag and its attributes; the shadow root is the element's, and React neither hydrates it nor renders into it. Light-DOM children are React's: an element that writes into itself, and not into a shadow root, needs the `dangerouslySetInnerHTML={{ __html: "" }}` [an entry's mount point needs](client-entries.md#beside-react-and-across-navigations).
- **It stays when the page is rendered again in place**: `revalidate()`, a form action answering on its own address. The document is kept, the element with it, its state included; an attribute the new render changes is changed on it, so an element that should follow one declares `static observedAttributes` and an `attributeChangedCallback`.
- **A navigation to or from its page is a page load.** Client navigation steps aside wherever an entry is involved, so the entry runs once per document and defines the element for it: nothing is left registered under a page that did not ask for it, and the element starts again from its attributes. State that must outlive a navigation is the server's, or `sessionStorage`'s.
- **It works on a `hydrate = false` page**, where the entry is all the JavaScript there is.
- **Before the entry runs the tag is an unknown element**, drawn as an empty inline box: give it a size in the page's stylesheet, `vote-button:not(:defined) { display: inline-block; min-width: 6ch }`, so nothing moves when it is defined. Declarative shadow DOM — a `<template shadowrootmode="open">` the server renders inside the tag — draws it before any script; `connectedCallback` then finds `this.shadowRoot` already there and wires it instead of filling it.

Under the default [Content Security Policy](security.md) nothing more is needed: the entry is a script of the app's origin with the render's nonce. A stylesheet inside a shadow root is a `<style>` element, which the default `style-src` refuses without the nonce: style the element with `adoptedStyleSheets` and a `CSSStyleSheet` built in the entry, or from outside with `::part()`.
