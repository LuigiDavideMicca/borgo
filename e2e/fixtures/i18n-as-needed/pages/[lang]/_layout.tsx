import type { LayoutProps } from "borgo-framework";
import { i18n } from "../../i18n";

// a slot under the language's layout: what is opened over a page is in the page's language
export default function Frame({ children, modal }: LayoutProps<() => {}, "modal">) {
  return (
    <div>
      <nav>
        <a id="en-home" href={i18n.href("en", "/")}>en</a> <a id="en-about" href={i18n.href("en", "/about")}>en about</a>{" "}
        <a id="it-home" href={i18n.href("it", "/")}>it</a> <a id="it-about" href={i18n.href("it", "/about")}>it about</a>
      </nav>
      <input id="note" />
      {children}
      <div id="modal-slot">{modal}</div>
    </div>
  );
}
