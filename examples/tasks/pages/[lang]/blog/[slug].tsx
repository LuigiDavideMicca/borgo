import { content, notFound, type Head, type LoaderContext, type PrerenderContext } from "borgo-framework";
import { i18n } from "@/i18n";

// one post: its html was written by the build, and the page only places it
export const hydrate = false;
export const prerender = true;
export const prerenderPaths = ({ lang }: PrerenderContext) => content.getCollection("blog", { lang }).map((post) => ({ slug: post.slug }));

export async function loader({ params, lang }: LoaderContext<"/[lang]/blog/[slug]">) {
  const post = content.getEntry("blog", params.slug, { lang });
  if (!post) return notFound();
  return { title: post.title, excerpt: post.excerpt, date: post.data.date, tags: post.data.tags, html: post.html, toc: post.toc, minutes: post.minutes, alternates: post.alternates, lang: lang ?? "" };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

// a post is written in the languages it is written in, not in every one of
// i18n.ts: the head names those, and borgo's own alternates - one per
// language of the route, a 404 for a post with no translation - step aside
export const head = ({ title, excerpt, alternates, lang }: Props): Head => ({
  title,
  meta: [
    { name: "description", content: excerpt },
    { property: "og:title", content: title },
    { property: "og:image", content: `${i18n.origin}/preview.png` },
  ],
  links: [
    ...(alternates[lang] ? [{ rel: "canonical", href: i18n.origin + alternates[lang] }] : []),
    ...Object.entries(alternates).map(([hreflang, path]) => ({ rel: "alternate", hreflang, href: i18n.origin + path })),
    ...(alternates[i18n.defaultLanguage] ? [{ rel: "alternate", hreflang: "x-default", href: i18n.origin + alternates[i18n.defaultLanguage] }] : []),
  ],
});

export default function Post({ title, date, tags, html, toc, minutes, alternates }: Props) {
  return (
    <main className="post">
      <h1>{title}</h1>
      <p className="meta">
        <time>{date}</time> · {minutes} min · {tags.join(", ")}
      </p>
      <nav className="toc" aria-label="On this page">
        {toc.map((entry) => (
          <a key={entry.id} href={`#${entry.id}`} data-depth={entry.depth}>
            {entry.text}
          </a>
        ))}
      </nav>
      <article dangerouslySetInnerHTML={{ __html: html }} />
      <ul className="translations">
        {Object.entries(alternates).map(([lang, url]) => (
          <li key={lang}>
            <a href={url} hrefLang={lang}>
              {lang}
            </a>
          </li>
        ))}
      </ul>
    </main>
  );
}
