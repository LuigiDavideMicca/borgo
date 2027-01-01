import type { Head, HeadContext, LoaderContext } from "borgo-framework";
import { content, defineCard, href, notFound } from "borgo-framework";
import { DocsSearch } from "@/components/DocsSearch";
import { display } from "@/fonts";
import { Card, clip } from "@/lib/card";
import { docSections } from "@/lib/docs";
import { AUTHOR, AUTHOR_SITE, REPO, doc as docHref, seo } from "@/lib/site";

export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

export async function loader({ params }: LoaderContext<"/docs/[slug]">) {
  const entry = content.getEntry("docs", params.slug);
  // a page that is not in the docs is a page that is not there: the 404
  // page, with a 404, which links to the index
  if (!entry) return notFound();
  const sections = docSections();
  const groups = sections.flatMap((s) => s.groups);
  const pages = groups.flatMap((g) => g.pages);
  const at = pages.findIndex((p) => p.slug === entry.slug);
  const link = (i: number) => (pages[i] ? { slug: pages[i].slug, title: pages[i].title } : null);
  return {
    doc: {
      slug: entry.slug,
      title: entry.title,
      description: entry.excerpt,
      group: groups.find((g) => g.pages.some((p) => p.slug === entry.slug))!.name,
      section: sections.find((s) => s.groups.some((g) => g.pages.some((p) => p.slug === entry.slug)))!.name,
      minutes: entry.minutes,
      // a short word of code is not broken over two lines, a long one may be
      html: entry.html.replace(/(?<!<pre[^>]*>)<code>([^<]{1,24})<\/code>/g, '<code class="w">$1</code>'),
      toc: entry.toc,
    },
    prev: link(at - 1),
    next: link(at + 1),
    sections: sections.map((s) => ({ name: s.name, groups: s.groups.map((g) => ({ name: g.name, pages: g.pages.map((p) => ({ slug: p.slug, title: p.title })) })) })),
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

export default function Doc({ doc, prev, next, sections, search }: Props) {
  const list = (pages: Array<{ slug: string; title: string }>) => (
    <ul>
      {pages.map((p) => (
        <li key={p.slug}>
          <a href={docHref(p.slug)} aria-current={p.slug === doc.slug ? "page" : undefined}>
            {p.title}
          </a>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="doc">
      {/* always at hand: over the list of pages on a wide window, under the
          header on a phone, where the two lists are popovers */}
      <div className="doc-bar">
        <DocsSearch index={search} />
        <button type="button" className="doc-open pages" popoverTarget="doc-pages">
          Pages
        </button>
        {doc.toc.length > 0 && (
          <button type="button" className="doc-open here" popoverTarget="doc-toc">
            On this page
          </button>
        )}
      </div>

      <nav className="doc-side" id="doc-pages" popover="auto" aria-label="The docs">
        {sections.map((s) => (
          <section key={s.name}>
            <h2 className="side-h">{s.name}</h2>
            {s.groups.length === 1
              ? list(s.groups[0]!.pages)
              : s.groups.map((g) => (
                  <details key={g.name} open={g.name === doc.group}>
                    <summary>{g.name}</summary>
                    {list(g.pages)}
                  </details>
                ))}
          </section>
        ))}
      </nav>

      <main className="doc-main">
        <nav className="crumbs" aria-label="Breadcrumb">
          <a href={href("/docs")}>Docs</a>
          <span aria-hidden="true">/</span>
          <span>{doc.section}</span>
          {doc.group !== doc.section && (
            <>
              <span aria-hidden="true">/</span>
              <span>{doc.group}</span>
            </>
          )}
        </nav>
        <article className="prose">
          <h1>{doc.title}</h1>
          <p className="doc-meta">
            <span>{doc.minutes} min read</span>
            <a href={`${REPO}/edit/main/docs/${doc.slug}.md`} rel="noopener">
              Edit this page on GitHub
            </a>
            <a href={`${docHref(doc.slug)}.md`}>As Markdown</a>
          </p>
          <div dangerouslySetInnerHTML={{ __html: doc.html }} />
        </article>
        <nav className="doc-next" aria-label="Previous and next page">
          {prev && (
            <a href={docHref(prev.slug)} rel="prev">
              <small>Previous</small>
              <span>{prev.title}</span>
            </a>
          )}
          {next && (
            <a href={docHref(next.slug)} rel="next" className="right">
              <small>Next</small>
              <span>{next.title}</span>
            </a>
          )}
        </nav>
      </main>

      {doc.toc.length > 0 && (
        <nav className="toc" id="doc-toc" popover="auto" aria-label="On this page">
          <h2 className="side-h">On this page</h2>
          <ul>
            {doc.toc.map((t) => (
              <li key={t.id} data-depth={t.depth}>
                <a href={`#${t.id}`}>{t.text}</a>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}
