import { Island } from "borgo-framework";

// no page bundle: the island's entry and the client entry are all the
// javascript of this document, and the store is the one thing both import
export const hydrate = false;
export const scripts = ["panel"];

export default function Home() {
  return (
    <main>
      <h1>One store</h1>
      <Island name="Counter" />
      <div data-panel />
      <a href="/benchmarks">benchmarks</a>
    </main>
  );
}
