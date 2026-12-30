import type { Head, HeadContext, LoaderContext } from "borgo-framework";
import { content, defineCard, href, Island, notFound } from "borgo-framework";
import { display } from "@/fonts";
import { Card, clip } from "@/lib/card";
import { docGroups } from "@/lib/docs";
import { AUTHOR, AUTHOR_SITE, REPO, doc as docHref, seo } from "@/lib/site";

export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

export async function loader({ params }: LoaderContext<"/docs/[slug]">) {
  const entry = content.getEntry("docs", params.slug);
  // a page that is not in the docs is a page that is not there: the 404
  // page, with a 404, which links to the index
  if (!entry) return notFound();
  const groups = docGroups();
  const pages = groups.flatMap((g) => g.pages);
  const at = pages.findIndex((p) => p.slug === entry.slug);
  const link = (i: number) => (pages[i] ? { slug: pages[i].slug, title: pages[i].title } : null);
  return {
    doc: {
      slug: entry.slug,
      title: entry.title,
      description: entry.excerpt,
      group: groups.find((g) => g.pages.some((p) => p.slug === entry.slug))!.name,
      minutes: entry.minutes,
      html: entry.html,
      toc: entry.toc,
    },
    prev: link(at - 1),
    next: link(at + 1),
    groups: groups.map((g) => ({ name: g.name, pages: g.pages.map((p) => ({ slug: p.slug, title: p.title })) })),
    search: content.searchIndex("docs"),
  };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

export const head = ({ doc }: Props, ctx: HeadContext): Head => {
  const { origin } = ctx;
  const path = docHref(doc.slug);
  const page = seo(ctx, path, doc.title, doc.description);
  return {
    ...page,
    // the same page as Markdown, for whoever reads it with a program
    links: [...(page.links ?? []), { rel: "alternate", type: "text/markdown", href: `${path}.md` }],
    // what a search engine reads about the page beyond its text
    jsonLd: origin
      ? [
          {
            "@context": "https://schema.org",
            "@type": "TechArticle",
            headline: doc.title,
            description: doc.description,
            url: origin + path,
            inLanguage: "en",
            isPartOf: { "@id": `${origin}/#website` },
            about: { "@id": `${origin}/#software` },
            author: { "@type": "Person", name: AUTHOR, url: AUTHOR_SITE },
          },
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "borgo", item: origin },
              { "@type": "ListItem", position: 2, name: "Docs", item: origin + href("/docs") },
              { "@type": "ListItem", position: 3, name: doc.title, item: origin + path },
            ],
          },
        ]
      : [],
  };
};

// each page of the docs has its own card: its title, and what it covers
export const card = defineCard<Props>({
  render: ({ doc }) => <Card eyebrow={`borgo docs · ${doc.group}`} title={doc.title} sub={clip(doc.description)} />,
  alt: ({ doc }) => `borgo docs: ${doc.title}`,
  fonts: [display],
  revalidate: 86400,
});

export default function Doc({ doc, prev, next, groups, search }: Props) {
  return (
    <div className="doc">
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
          <Island name="Search" props={{ index: search }} />
          {groups.map((g) => (
            <nav key={g.name} aria-label={g.name}>
              <p className="side-h">{g.name}</p>
              <ul>
                {g.pages.map((p) => (
                  <li key={p.slug}>
                    <a href={docHref(p.slug)} aria-current={p.slug === doc.slug ? "page" : undefined}>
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
          <a href={href("/docs")}>Docs</a>
          <span aria-hidden="true">/</span>
          <span>{doc.group}</span>
        </nav>
        <article className="prose">
          <h1>{doc.title}</h1>
          <p className="doc-meta">
            {doc.minutes} min read ·{" "}
            <a href={`${REPO}/edit/main/docs/${doc.slug}.md`} rel="noopener">
              Edit this page on GitHub
            </a>{" "}
            · <a href={`${docHref(doc.slug)}.md`}>Markdown</a>
          </p>
          <div dangerouslySetInnerHTML={{ __html: doc.html }} />
        </article>
        <nav className="doc-next" aria-label="Previous and next page">
          {prev ? (
            <a href={docHref(prev.slug)} rel="prev">
              <small>← Previous</small>
              <span>{prev.title}</span>
            </a>
          ) : (
            <span />
          )}
          {next ? (
            <a href={docHref(next.slug)} rel="next" className="right">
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
