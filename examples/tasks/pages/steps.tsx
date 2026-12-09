import { ApiError, api, navigate, revalidate, type LoaderContext } from "borgo-framework";
import { useState } from "react";
import { pageHead } from "@/lib/head";

export const head = pageHead("Steps · borgo", "/steps");

// navigation from code: what no link expresses. The loader counts its own
// runs, so the page can show that revalidate() ran it again and nothing else
let runs = 0;

export async function loader(_: LoaderContext) {
  return { runs: ++runs };
}

export default function Steps({ runs }: { runs: number }) {
  // state that a reload would lose and a revalidation must keep
  const [clicks, setClicks] = useState(0);
  // the typed client from the browser: the route is checked against the map
  // borgogen wrote, the csrf header is attached, a refusal is an ApiError
  const [made, setMade] = useState("");
  const read = async (id: number) => {
    try {
      const { task } = await api("GET /api/tasks/{id}", { params: { id } });
      setMade(String(task.ID));
    } catch (error) {
      setMade(error instanceof ApiError ? `refused ${error.status}` : "failed");
    }
  };
  const make = async (title: string) => {
    try {
      const { task } = await api("POST /api/tasks", { body: { title } });
      setMade(String(task.ID));
    } catch (error) {
      setMade(error instanceof ApiError ? `refused ${error.status}` : "failed");
    }
  };
  return (
    <main>
      <h1>Steps</h1>
      <p>
        Loader runs: <strong data-testid="runs">{runs}</strong>. Clicks: <strong data-testid="clicks">{clicks}</strong>.
      </p>
      <p>
        <button
          data-testid="again"
          onClick={() => {
            setClicks((n) => n + 1);
            revalidate();
          }}
        >
          Run the loader again
        </button>{" "}
        <button data-testid="go" onClick={() => navigate("/slow")}>
          Go to Streaming
        </button>{" "}
        <button data-testid="swap" onClick={() => navigate("/about", { replace: true })}>
          Replace with About
        </button>
      </p>
      <p>
        <button data-testid="make" onClick={() => make("made from the browser")}>
          Add a task from here
        </button>{" "}
        <button data-testid="missing" onClick={() => read(2147483647)}>
          Read one that is not there
        </button>{" "}
        <output data-testid="made">{made}</output>
      </p>
    </main>
  );
}
