import { csrfToken, navigate } from "borgo-framework/client";

// a custom element: the browser's own component, with no framework. What it
// draws is in its shadow root, which React never renders into, so the page
// around it may be one React hydrates
class XCounter extends HTMLElement {
  #count = 0;
  #button = document.createElement("button");

  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: "open" }).append(this.#button);
    this.#button.addEventListener("click", () => {
      this.#count++;
      this.#draw();
    });
    // what borgo gives code that is not React: here, the token a request
    // written by hand would carry
    this.dataset.token = csrfToken() ? "held" : "none";
    this.#draw();
  }

  #draw() {
    this.#button.textContent = `${this.getAttribute("label") ?? "count"} ${this.#count}`;
  }

  // as a link would go there: from a page with an entry, a page load
  go(to: string) {
    return navigate(to);
  }
}

// an entry runs once per document; the guard is for a module loaded twice
if (!customElements.get("x-counter")) customElements.define("x-counter", XCounter);
