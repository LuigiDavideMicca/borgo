import { Island } from "borgo-framework";
import { asked, double, loadDeps } from "@/lib/deps";

// a page of server components: never hydrated, so nothing here is sent to
// the browser but the three islands
export const hydrate = false;

async function Deps() {
  const deps = await loadDeps();
  return (
    <ul data-testid="deps">
      {deps.map((d) => (
        <li key={d}>{d}</li>
      ))}
    </ul>
  );
}

// the second component to ask: the same request, so the same answer, asked once
async function DepCount() {
  const deps = await loadDeps();
  return <p data-testid="dep-count">{deps.length} dependencies, asked {asked.times} time(s)</p>;
}

function Same() {
  // an object each time it runs: equal by identity only when cache() answered
  return <p data-testid="same">{String(double(21) === double(21))} {double(21).n}</p>;
}

export default function Home({ params }: { params: Record<string, string> }) {
  const n = 2;
  return (
    <main>
      <h1>Server pages</h1>
      <p data-testid="text">
        text {n} and {"more"} text
      </p>
      <Deps />
      <DepCount />
      <Same />
      <Island name="Counter" props={{ start: 1 }} />
      <Island name="IdField" props={{ label: "first" }} />
      <Island name="IdField" props={{ label: "second" }} />
      <Island name="Nest" />
      <a href="/plain">plain</a>
      <span hidden>{Object.keys(params ?? {}).length}</span>
    </main>
  );
}
