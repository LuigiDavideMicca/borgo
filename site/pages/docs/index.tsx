import type { HeadContext } from "borgo-framework";
import { content, href} from "borgo-framework";
import { DocsSearch } from "@/components/DocsSearch";
import { BuildingOf, Grain, type Building } from "@/components/Scene";
import { clip } from "@/lib/card";
import { docSections } from "@/lib/docs";
import { doc, seo } from "@/lib/site";

const WORDS = "Every page of borgo's documentation: what to read first, one page for each thing an app needs, and the reference.";

export const head = (_: unknown, ctx: HeadContext) => seo(ctx, href("/docs"), "Docs", WORDS);
export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

export async function loader() {
  return { sections: docSections(), search: content.searchIndex("docs") };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

// the house of each group, the one it has on the home page, and the name the
// group's section had before 2.0: links to those still land beside it
const HOUSE: Record<string, { house: Building; was?: string }> = {
  Pages: { house: "pages", was: "Pages" },
  Access: { house: "access", was: "Go-API" },
  "Data and jobs": { house: "data" },
  "A site to be found": { house: "files", was: "Site-features" },
  "Going online": { house: "online", was: "Operate" },
  "Building and testing": { house: "jobs", was: "Develop" },
  Recipes: { house: "realtime", was: "Recipes" },
};

export default function Docs({ sections, search }: Props) {
  const [learn, todo, look] = sections as [Props["sections"][0], Props["sections"][0], Props["sections"][0]];
  return (
    <main className="docs-home">
      <Grain />
      <header className="docs-head">
        <h1>Documentation</h1>
        <div className="docs-find">
          <DocsSearch index={search} />
          <nav aria-label="Parts of the documentation">
            <a href="#g-Start">Learn</a>
            <a href="#do">Do one thing</a>
            <a href="#g-Reference">Look up</a>
          </nav>
        </div>
      </header>

      <section className="learn" id="g-Start" aria-labelledby="learn-h">
        <div className="learn-say">
          <h2 id="learn-h">{learn.name}</h2>
          <p>{learn.say}</p>
          <a className="btn primary" href={doc("getting-started")}>
            Start building
          </a>
        </div>
        <ol>
          {learn.groups[0]!.pages.map((p) => (
            <li key={p.slug}>
              <a href={doc(p.slug)}>{p.title}</a>
              <p>{p.description}</p>
              <span className="mins">{p.minutes} min</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="todo" id="do" aria-labelledby="do-h">
        <h2 id="do-h">{todo.name}</h2>
        <p>{todo.say}</p>
        <div className="todo-groups">
          {todo.groups.map((g) => (
            <div key={g.name} id={HOUSE[g.name]?.was && `g-${HOUSE[g.name]!.was}`} className={g.name === "Recipes" ? "wide" : undefined}>
              {HOUSE[g.name] && <BuildingOf name={HOUSE[g.name]!.house} />}
              <h3>{g.name}</h3>
              <ul>
                {g.pages.map((p) => (
                  <li key={p.slug}>
                    <a href={doc(p.slug)}>{p.title}</a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="look" id="g-Reference" aria-labelledby="look-h">
        <div id="g-More">
          <h2 id="look-h">{look.name}</h2>
          <p>{look.say}</p>
        </div>
        <ul>
          {look.groups[0]!.pages.map((p) => (
            <li key={p.slug}>
              <a href={doc(p.slug)}>{p.title}</a>
              <p>{clip(p.description, 100)}</p>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
