import { CsrfField, redirect, useApi, type ActionContext } from "borgo-framework";
import { LiveNotes } from "@/components/live-notes";
import { FormError } from "@/lib/form-error";
import { pageHead } from "@/lib/head";

export const head = pageHead("Notes · {{name}}", "/", "a borgo app with auth, crud and realtime");

// a server page: its components run on the server, and the browser gets their
// HTML. The forms work without javascript; components/live-notes.tsx, which
// begins with "use client", is the only code of this page that is sent
export const hydrate = false;

// both forms below post here
export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  if (form.has("remove")) {
    await api("DELETE /api/notes/{id}", { params: { id: String(form.get("remove")) } });
    return redirect("/");
  }
  const title = String(form.get("title") ?? "").trim();
  const body = String(form.get("body") ?? "");
  // what is returned is the page's actionData: the message, and what was typed
  if (!title) return { error: "give the note a title", body };
  await api("POST /api/notes", { body: { title, body } });
  return redirect("/");
}

// a component asks the Go API for what it draws, where it draws it: the route
// and the shape of the answer both come from the generated api types
async function Notes() {
  const api = useApi();
  const notes = (await api("GET /api/notes")).notes ?? [];
  return (
    <form method="post">
      <CsrfField />
      <ul className="notes">
        {notes.map((n) => (
          <li key={n.id}>
            <span>{n.title}</span>
            <button type="submit" name="remove" value={n.id} aria-label={`Remove ${n.title}`}>
              ✕
            </button>
          </li>
        ))}
      </ul>
    </form>
  );
}

export default function Home({ actionData }: { actionData?: { error?: string; body?: string } }) {
  return (
    <main>
      <h1>Notes</h1>
      <p>Drawn on the server, with data from the Go API. Changes go through a borgo action.</p>
      <form method="post">
        <CsrfField />
        <input name="title" aria-label="Title" placeholder="Title" />
        <input name="body" aria-label="Details" placeholder="Details (optional)" defaultValue={actionData?.body} />
        <button type="submit">Add</button>
      </form>
      <FormError of={actionData} />
      <Notes />
      <LiveNotes />
    </main>
  );
}
