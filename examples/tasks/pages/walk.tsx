import { pageHead } from "@/lib/head";

export const head = pageHead("Walk · borgo", "/walk");

// never rendered: middleware.ts answers this address with /steps. It is here
// so the address has a page - the one the client's router would hydrate, and
// must not
export default function Walk() {
  return (
    <main>
      <h1>Walk</h1>
      <p>middleware.ts rewrites this address: seeing this page is the bug.</p>
    </main>
  );
}
