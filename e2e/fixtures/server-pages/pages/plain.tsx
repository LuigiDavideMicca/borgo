import { Island } from "borgo-framework";

// hydrate = false with nothing asynchronous: the page 1.x already had
export const hydrate = false;

export default function Plain() {
  return (
    <main>
      <h1>Plain</h1>
      <p>
        one {1} two {2}
      </p>
      <Island name="Counter" props={{ start: 5 }} client="visible" />
      <a href="/">home</a>
    </main>
  );
}
