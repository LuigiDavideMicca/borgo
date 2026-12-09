import { CsrfField, defineForm, field, redirect, useActionPending, type ActionContext, type FormFailure } from "borgo-framework";
import { pageHead } from "@/lib/head";

export const head = pageHead("Notes · borgo tasks", "/notes");

// what the add form sends, as a schema: parse gives a typed object, or an
// error for each field that is wrong and what was sent, to show beside the
// field and to fill the form again with - with JavaScript or without
const note = defineForm({
  title: field.text({ min: 3, max: 80 }),
  priority: field.choice(["low", "high"]),
  due: field.date({ optional: true }),
});

type Note = { id: number; title: string; priority: "low" | "high"; due?: string };

// a demo keeps its notes in the render service's memory
let notes: Note[] = [];
let next = 1;

export async function loader() {
  return { notes };
}

// two actions on one page, each named by the address the form posts to:
// "?/add" and "?/clear". The csrf check is the same for both
export const actions = {
  add: async ({ request }: ActionContext) => {
    const form = await note.parse(request);
    if (!form.ok) return form.failure;
    // a title that asks for it is slow, so the pending state can be seen
    if (form.data.title.includes("slow")) await Bun.sleep(800);
    notes = [{ id: next++, ...form.data }, ...notes].slice(0, 50);
    return { added: form.data.title };
  },
  clear: async () => {
    notes = [];
    return redirect("/notes");
  },
};

type ActionData = (FormFailure<typeof note.schema> & { added?: undefined }) | { added: string; errors?: undefined; values?: undefined };

export default function Notes({ notes, actionData }: { notes: Note[]; actionData?: ActionData }) {
  const adding = useActionPending("add");
  const errors = actionData?.errors ?? {};
  const values = actionData?.values ?? {};
  return (
    <main className="notes">
      <h1>Notes</h1>
      <form method="post" action="?/add" id="add-note" noValidate>
        <CsrfField />
        <label>
          Title <input name="title" defaultValue={String(values.title ?? "")} aria-invalid={!!errors.title} />
        </label>
        {errors.title && <p className="error" data-testid="title-error">{errors.title}</p>}
        <label>
          Priority
          <select name="priority" defaultValue={String(values.priority ?? "")}>
            <option value="">Choose</option>
            <option value="low">Low</option>
            <option value="high">High</option>
          </select>
        </label>
        {errors.priority && <p className="error" data-testid="priority-error">{errors.priority}</p>}
        <label>
          Due <input name="due" type="date" defaultValue={String(values.due ?? "")} />
        </label>
        {errors.due && <p className="error" data-testid="due-error">{errors.due}</p>}
        <button disabled={adding.pending} data-testid="add">
          {adding.pending ? "Saving…" : "Add"}
        </button>
      </form>
      {actionData?.added && <p data-testid="added">Added {actionData.added}</p>}
      <ul data-testid="notes">
        {notes.map((n) => (
          <li key={n.id}>
            {n.title} · {n.priority}
            {n.due && ` · ${n.due}`}
          </li>
        ))}
      </ul>
      <form method="post" action="?/clear">
        <CsrfField />
        <button data-testid="clear">Clear</button>
      </form>
    </main>
  );
}
