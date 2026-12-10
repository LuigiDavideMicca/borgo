import { content } from "borgo-framework";

export const hydrate = false;

// the runs as content.ts's data collection holds them: read from memory, no
// file touched at request time
export async function loader() {
  const runs = content.getCollection("runs").map((entry) => ({
    id: entry.id,
    fastest: entry.data.fastest,
    best: entry.data.best,
    by: content.getEntry("people", entry.data.by)?.data.name ?? "nobody",
  }));
  return { runs, people: content.getCollection("people").length };
}

export default function Benchmarks({ runs, people }: { runs: Array<{ id: string; fastest: string; best: number; by: string }>; people: number }) {
  return (
    <main>
      <h1>Benchmarks</h1>
      <p id="people">{people}</p>
      <ol id="runs">
        {runs.map((run) => (
          <li key={run.id} data-run={run.id}>
            <b>{run.fastest}</b> <span>{run.best}</span> <i>{run.by}</i>
          </li>
        ))}
      </ol>
    </main>
  );
}
