import { pageHead } from "@/lib/head";

export const head = pageHead("Now · {{name}}", "/now", "a page cached and re-rendered on a clock");

// isr, the easy version: one export and this page is rendered once, cached,
// and shared with every visitor for 60 seconds, then re-rendered on the next
// request. reload and the timestamp holds until the minute is up. cached
// in production only (`bun run build && bun run start`); dev always renders fresh.
export const revalidate = 60;

// no javascript: the page is what the server rendered and nothing else. A
// time written while rendering is a different time in the browser, and a
// page that hydrates would find the two apart and say so in the console.
// One that needs both - a rendered time and a hydrated page - renders the
// time from the loader's data, which is the same on both sides.
export const hydrate = false;

export default function Now() {
  return (
    <main>
      <h1>Now-ish</h1>
      <p>
        This copy was rendered at <strong>{new Date().toISOString()}</strong> and is at most a
        minute old — <code>revalidate = 60</code> is the whole setup.
      </p>
      <p>
        <a href="/">← Back home</a>
      </p>
    </main>
  );
}
