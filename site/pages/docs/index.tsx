import type { HeadContext } from "borgo-framework";
import { content, href, Island } from "borgo-framework";
import { docGroups } from "@/lib/docs";
import { doc, seo } from "@/lib/site";

const WORDS = "Every page of borgo's documentation: getting started, pages and routing, the typed bridge, realtime, auth, security, deploying, and the reference.";

export const head = (_: unknown, ctx: HeadContext) => seo(ctx, href("/docs"), "Docs", WORDS);
export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

export async function loader() {
  return { groups: docGroups(), search: content.searchIndex("docs") };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

export default function Docs({ groups, search }: Props) {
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
          <Island name="Search" props={{ index: search }} />
          <a className="btn primary" href={doc("getting-started")}>
            Begin with Getting started
          </a>
        </div>
      </header>
      {groups.map((g) => (
        <section key={g.name} className="doc-group" aria-labelledby={`g-${g.name.replaceAll(" ", "-")}`}>
          <h2 id={`g-${g.name.replaceAll(" ", "-")}`}>{g.name}</h2>
          <ul className="doc-cards">
            {g.pages.map((p) => (
              <li key={p.slug}>
                <a href={doc(p.slug)}>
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
