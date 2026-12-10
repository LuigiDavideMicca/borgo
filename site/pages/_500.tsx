import { href } from "borgo-framework";

export const head = { title: "Something broke · borgo", meta: [{ name: "robots", content: "noindex" }] };
export const hydrate = false;

export default function Broken() {
  return (
    <main className="lost">
      <div className="lost-text">
        <p className="eyebrow">500</p>
        <h1>
          Something broke <em>on our side</em>.
        </h1>
        <p className="lede">The page could not be rendered, and the error has been logged. Try again in a moment.</p>
        <p className="actions">
          <a className="btn primary" href={href("/")}>
            Back to the square
          </a>
        </p>
      </div>
    </main>
  );
}
