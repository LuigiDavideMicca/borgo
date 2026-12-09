import { pageHead } from "@/lib/head";

export const head = pageHead("Framed · borgo tasks", "/framed");

// no page bundle, and no <Island> of its own: the one island on it comes
// from the layout's component, and still hydrates
export const hydrate = false;

export default function Framed() {
  return (
    <main>
      <h1>Framed</h1>
      <p>A page without islands of its own, under a layout whose component has one.</p>
    </main>
  );
}
