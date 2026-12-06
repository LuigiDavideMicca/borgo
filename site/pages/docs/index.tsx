import { Island } from "borgo-framework";
import { seo } from "@/lib/site";

const WORDS = "Every page of borgo's documentation: getting started, pages and routing, the typed bridge, realtime, auth, security, deploying, and the reference.";

export const head = () => seo("/docs", "Docs", WORDS);
export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

export async function loader() {
  const { docs, docGroups } = await import("@/content.gen");
  const by = new Map(docs.map((d) => [d.slug, d]));
  return {
    groups: docGroups.map((g) => ({
      name: g.name,
      pages: g.slugs.map((s) => by.get(s)!).map((d) => ({ slug: d.slug, title: d.title, description: d.description, minutes: d.minutes })),
    })),
  };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

export default function Docs({ groups }: Props) {
  return (
    <main className="docs-home">
      <header className="page-head">
        <p className="eyebrow">Documentation</p>
        <h1>
          Read it <em>in order</em>, or jump to what you need.
        </h1>
        <p className="lede">
          The docs are written to be read: each page says what something is, why it is that way, and what it will cost you. They live beside the code and are
          checked against it, snippet by snippet.
        </p>
        <div className="page-tools">
          <Island name="Search" />
          <a className="btn primary" href="/docs/getting-started">
            Begin with Getting started
          </a>
        </div>
      </header>
      {groups.map((g) => (
        <section key={g.name} className="doc-group" aria-labelledby={`g-${g.name}`}>
          <h2 id={`g-${g.name}`}>{g.name}</h2>
          <ul className="doc-cards">
            {g.pages.map((p) => (
              <li key={p.slug}>
                <a href={`/docs/${p.slug}`}>
                  <h3>{p.title}</h3>
                  <p>{p.description}</p>
                  <span className="mins">{p.minutes} min read</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}
