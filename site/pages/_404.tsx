import { href } from "borgo-framework";
import { Scene } from "@/components/Scene";

export const head = { title: "Nothing lives at this address · borgo", meta: [{ name: "robots", content: "noindex" }] };
export const hydrate = false;

export default function NotFound() {
  return (
    <main className="lost">
      <div className="lost-text">
        <p className="eyebrow">404</p>
        <h1>
          Nothing lives at <em>this address</em>.
        </h1>
        <p className="lede">The lane ends here. The village is the other way.</p>
        <p className="actions">
          <a className="btn primary" href={href("/")}>
            Back to the square
          </a>
          <a className="btn" href={href("/docs")}>
            Read the docs
          </a>
        </p>
      </div>
      <div className="lost-scene" aria-hidden="true">
        <Scene />
      </div>
    </main>
  );
}
