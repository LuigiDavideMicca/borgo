import { useState } from "react";
import type { LayoutProps, LoaderContext } from "borgo-framework";

// The frame of a task is data too: the other tasks, and which one is open.
// A layout's loader takes what a page's takes, runs beside the page's - not
// before it - and what it returns is this component's props. The page under
// it never sees them, and asks only for its own task.
export async function loader({ api, params }: LoaderContext) {
  const { tasks } = await api("GET /api/tasks");
  return {
    open: params.id,
    others: (tasks ?? []).map((task) => ({ id: task.ID, title: task.title })),
  };
}

export default function TasksFrame({ children, open, others }: LayoutProps<typeof loader>) {
  // state of the frame: going from one task to another re-renders the page
  // and leaves this where it was, which a frame built into each page cannot do
  const [note, setNote] = useState("");
  return (
    <div className="tasks-frame">
      <aside aria-label="Tasks">
        <p data-testid="frame-count">
          {others.length} {others.length === 1 ? "task" : "tasks"}
        </p>
        <input aria-label="Scratch note" value={note} onChange={(event) => setNote(event.target.value)} />
        <ul>
          {others.map((task) => (
            <li key={task.id}>
              <a href={`/tasks/${task.id}`} aria-current={String(task.id) === open ? "page" : undefined}>
                {task.title}
              </a>
            </li>
          ))}
        </ul>
      </aside>
      {children}
    </div>
  );
}
