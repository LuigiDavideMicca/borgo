import type { Head } from "borgo-framework";

export const head: Head = { title: "Not found" };
export const hydrate = false;

export default function NotFound() {
  return (
    <main className="prose">
      <h1>Not found</h1>
      <p>
        There is nothing at this address. The <a href="/">home page</a> and the <a href="/blog">blog</a> are.
      </p>
    </main>
  );
}
