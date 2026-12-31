import { useApi } from "borgo-framework";
import { pageHead } from "@/lib/head";

export const head = pageHead("News · {{name}}", "/news", "a cached page, dropped by the api when the data changes");
export const hydrate = false;

// this page is drawn once, as nobody, kept, and sent to every visitor. The
// copy ends two ways - the clock (revalidate, in seconds) or the data: the
// handlers in api/notes.go call borgo.RevalidateTag("notes") the moment they
// write, and the next request draws it again. The name in the header is not
// in the copy: see components/session.tsx
export const revalidate = 300;
export const tags = ["notes"];

async function Count() {
  const api = useApi();
  const notes = (await api("GET /api/notes")).notes ?? [];
  return (
    <p>
      There {notes.length === 1 ? "is" : "are"} <strong>{notes.length}</strong> note
      {notes.length === 1 ? "" : "s"}, as of <time>{new Date().toISOString()}</time>.
    </p>
  );
}

export default function News() {
  return (
    <main>
      <h1>News</h1>
      <Count />
      <p>
        Reload: the time holds, this is a kept copy. Now add a note on the <a href="/">home page</a>{" "}
        and come back: the api called <code>borgo.RevalidateTag("notes")</code> when it wrote, and
        this page was drawn again. Without that call it would still be drawn again every{" "}
        <code>revalidate = 300</code> seconds.
      </p>
    </main>
  );
}
