import type { HeadContext } from "borgo-framework";
import { content, href } from "borgo-framework";
import { REPO, seo } from "@/lib/site";

const WORDS = "borgo measured beside Next.js, Astro, Hono, Elysia, Express, Fastify and plain Go: five scenarios, the biases stated first, and the rows borgo does not win.";

export const head = (_: unknown, ctx: HeadContext) => seo(ctx, href("/benchmarks"), "Benchmarks", WORDS);
export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

export function loader() {
  // the newest campaign of bench/results, as content.ts's schema cut it down
  const [run] = content.getCollection("bench");
  if (!run) throw new Error("no benchmark run in bench/results");
  return { bench: { file: `${run.slug}.json`, ...run.data } };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

const BIASES: Array<[string, string]> = [
  ["The harness and one of the subjects have the same author.", "borgo's author chose the scenarios and the load, and wrote the borgo implementation knowing its strengths. Nobody from the other frameworks has reviewed theirs."],
  ["The author is better at borgo than at the alternatives.", "Each competitor is a plain, idiomatic implementation. An expert would likely make it faster, so read each of their numbers as a floor."],
  ["A benchmark app is not an application.", "No database, no authentication, no real template. A framework that wins here by three times will not make your app three times faster."],
  ["It is self-hosted against self-hosted.", "Next.js is measured with next start on Node, not on Vercel: the deployment borgo competes with, and not the one Next.js is most tuned for."],
  ["It is one machine.", "The load generator runs on the same laptop as the server, and they compete for the same cores. Treat the numbers as conservative, and the small gaps as noise."],
];

const SAY: Record<string, string> = {
  "hello-json": "The floor: one tiny JSON object. It measures request plumbing, not application work. For borgo the Go binary on the public port answers it itself.",
  "api-list": "About 9 kB of JSON, generated on every request: serialization and writing a body.",
  "ssr-page": "A page rendered on the server for every request. The documents are not the same size, so this row is not like for like: a smaller response is less work.",
  "static-asset": "A 31,607-byte file, byte-identical for every implementation. Every plain router here serves it faster than borgo.",
  "memory-conn": "Memory held per open event stream, with 1,000 streams held. Less is better, and borgo is not the lightest.",
};

const fmt = (n: number, unit: string) => (unit === "KiB" ? n.toFixed(1) : Math.round(n).toLocaleString("en-US"));
// the run file's labels carry a major version that was not always the one measured: the name alone
const name = (label: string) => label.replace(/\s*\(.*\)$/, "").replace(/\s+\d+$/, "");

export default function Benchmarks({ bench }: Props) {
  const day = bench.capturedAt.slice(0, 10);
  // the report names the widest drift by the ids of the run file: here it is said in words
  const worstIn = bench.scenarios.find((s) => s.id === bench.worstDrift.scenario);
  const worstApp = worstIn?.rows.find((r) => r.app === bench.worstDrift.app);
  return (
    <main className="bench">
      <header className="page-head">
        <p className="eyebrow">Benchmarks</p>
        <h1>
          Measured, with the <em>biases first</em>.
        </h1>
        <p className="lede">
          A benchmark's credibility is decided by what its authors admit before the table, not after it. So the table comes second.
        </p>
      </header>

      <section className="wrap narrow" aria-labelledby="biases-h">
        <h2 id="biases-h">Five reasons to distrust this page</h2>
        <ol className="biases">
          {BIASES.map(([title, say]) => (
            <li key={title}>
              <b>{title}</b> {say}
            </li>
          ))}
        </ol>
        <p className="run-note">
          These figures are of <b>borgo {bench.borgo}</b>, measured on {day}: {bench.machine}. Later versions have not been run beside the others yet. Two sweeps over every implementation, the second in reverse order.{" "}
          <b>
            {bench.driftCount} of {bench.comparisons} comparisons drifted between the sweeps by more than their own run-to-run noise
          </b>{" "}
          (the widest, {name(worstApp?.label ?? bench.worstDrift.app)} on "{worstIn?.title ?? bench.worstDrift.scenario}", by {bench.worstDrift.percent}%). For those, the campaign measured the machine
          as much as the framework. Both sweeps are shown beside every bar.
        </p>
      </section>

      {bench.scenarios.map((s) => {
        const top = Math.max(1, ...s.rows.map((r) => r.median));
        const lessIsBetter = s.unit === "KiB";
        return (
          <section key={s.id} className="wrap narrow scenario" aria-labelledby={`s-${s.id}`}>
            <h2 id={`s-${s.id}`}>
              {s.title} <code>{s.path}</code>
            </h2>
            <p className="sub">{SAY[s.id] ?? ""}</p>
            <ul className="bars full" aria-label={`${s.title}, ${s.unit}, ${lessIsBetter ? "less is better" : "more is better"}`}>
              {s.rows.map((r) => (
                <li key={r.app} data-own={r.app === "borgo" ? "" : undefined}>
                  <span className="bar-name">{name(r.label)}</span>
                  <span className="bar-track">
                    <i style={{ width: `${(r.median / top) * 100}%` }} />
                  </span>
                  <span className="bar-num">
                    {fmt(r.median, s.unit)} <small>{s.unit}</small>
                    <em>{r.sweeps.map((v) => fmt(v, s.unit)).join(" / ")}</em>
                  </span>
                </li>
              ))}
            </ul>
            <p className="bar-key">{lessIsBetter ? "Less is better." : "More is better."} The large figure is the median of the two sweeps; the small ones are each sweep.</p>
          </section>
        );
      })}

      <section className="wrap narrow" aria-labelledby="yours-h">
        <h2 id="yours-h">The numbers worth quoting are your own</h2>
        <p className="sub">
          The harness checks every response against a contract before it generates any load, so a fast wrong answer is not a result. It runs on your machine with
          one command, <code>bun bench/run.ts</code>.
        </p>
        <p className="actions">
          <a className="btn primary" href={`${REPO}/blob/main/bench/README.md`} rel="noopener">
            The method and its limits
          </a>
          <a className="btn" href={`${REPO}/blob/main/bench/results/${bench.file.replace(/\.json$/, ".md")}`} rel="noopener">
            The full report of this run
          </a>
          <a className="btn ghost" href={`${REPO}/blob/main/bench/CONTRACT.md`} rel="noopener">
            The contract
          </a>
        </p>
      </section>
    </main>
  );
}
