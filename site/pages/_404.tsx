import { href } from "borgo-framework";
import { Scene } from "@/components/Scene";

export const head = { title: "Nothing lives at this address · borgo", meta: [{ name: "robots", content: "noindex" }] };
export const hydrate = false;

export default function NotFound() {
  return (
    <main className="lost">
      <div className="lost-text">
                <h1>
          Nothing lives at this address.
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
      <Scene />
    </main>
  );
}
