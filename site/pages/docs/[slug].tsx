import type { Head, LoaderContext } from "borgo-framework";
import { defineCard, Island, notFound } from "borgo-framework";
import { serif } from "@/fonts";
import { Card, clip } from "@/lib/card";
import { AUTHOR, AUTHOR_SITE, REPO, SITE, seo } from "@/lib/site";

export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

export async function loader({ params }: LoaderContext) {
  const { docs, docGroups } = await import("@/content.gen");
  const at = docs.findIndex((d) => d.slug === params.slug);
  // a page that is not in the docs is a page that is not there: the 404
  // page, with a 404, which links to the index
  if (at < 0) return notFound();
  const doc = docs[at];
  const link = (i: number) => (docs[i] ? { slug: docs[i].slug, title: docs[i].title } : null);
  const titles = new Map(docs.map((d) => [d.slug, d.title]));
  return {
    doc: { slug: doc.slug, title: doc.title, description: doc.description, group: doc.group, minutes: doc.minutes, html: doc.html, toc: doc.toc },
    prev: link(at - 1),
    next: link(at + 1),
    groups: docGroups.map((g) => ({ name: g.name, pages: g.slugs.map((s) => ({ slug: s, title: titles.get(s) ?? s })) })),
  };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

export const head = ({ doc }: Props): Head => seo(`/docs/${doc.slug}`, doc.title, doc.description);

// each page of the docs has its own card: its title, and what it covers
export const card = defineCard<Props>({
  render: ({ doc }) => <Card eyebrow={`borgo docs · ${doc.group}`} title={doc.title} sub={clip(doc.description)} />,
  alt: ({ doc }) => `borgo docs: ${doc.title}`,
  fonts: [serif],
  revalidate: 86400,
});

export default function Doc({ doc, prev, next, groups }: Props) {
  const ld = {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: doc.title,
    description: doc.description,
    url: `${SITE}/docs/${doc.slug}`,
    inLanguage: "en",
    isPartOf: { "@id": `${SITE}/#website` },
    about: { "@id": `${SITE}/#software` },
    author: { "@type": "Person", name: AUTHOR, url: AUTHOR_SITE },
  };
  const crumbs = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "borgo", item: SITE },
      { "@type": "ListItem", position: 2, name: "Docs", item: `${SITE}/docs` },
      { "@type": "ListItem", position: 3, name: doc.title, item: `${SITE}/docs/${doc.slug}` },
    ],
  };
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, "\u003c");
  return (
    <div className="doc">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json(ld) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json(crumbs) }} />

      <aside className="doc-side" aria-label="The docs">
        {/* on a phone the list of pages is folded away, and unfolds without a script */}
        <input type="checkbox" id="doc-menu" className="doc-menu-box" />
        <label htmlFor="doc-menu" className="doc-menu-label">
          <span>All pages</span>
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
            <path d="M2 4.5 6 8.5 10 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </label>
        <div className="doc-menu">
          <Island name="Search" />
          {groups.map((g) => (
            <nav key={g.name} aria-label={g.name}>
              <p className="side-h">{g.name}</p>
              <ul>
                {g.pages.map((p) => (
                  <li key={p.slug}>
                    <a href={`/docs/${p.slug}`} aria-current={p.slug === doc.slug ? "page" : undefined}>
                      {p.title}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </aside>

      <main className="doc-main">
        <nav className="crumbs" aria-label="Breadcrumb">
          <a href="/docs">Docs</a>
          <span aria-hidden="true">/</span>
          <span>{doc.group}</span>
        </nav>
        <article className="prose">
          <h1>{doc.title}</h1>
          <p className="doc-meta">
            {doc.minutes} min read ·{" "}
            <a href={`${REPO}/edit/main/docs/${doc.slug}.md`} rel="noopener">
              Edit this page on GitHub
            </a>
          </p>
          <div dangerouslySetInnerHTML={{ __html: doc.html }} />
        </article>
        <nav className="doc-next" aria-label="Previous and next page">
          {prev ? (
            <a href={`/docs/${prev.slug}`} rel="prev">
              <small>← Previous</small>
              <span>{prev.title}</span>
            </a>
          ) : (
            <span />
          )}
          {next ? (
            <a href={`/docs/${next.slug}`} rel="next" className="right">
              <small>Next →</small>
              <span>{next.title}</span>
            </a>
          ) : (
            <span />
          )}
        </nav>
      </main>

      <aside className="toc" aria-label="On this page">
        {doc.toc.length > 0 && (
          <>
            <p className="side-h">On this page</p>
            <ul>
              {doc.toc.map((t) => (
                <li key={t.id} data-depth={t.depth}>
                  <a href={`#${t.id}`}>{t.text}</a>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>
    </div>
  );
}
