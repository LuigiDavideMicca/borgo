import { content, type Head, type HeadContext, type LoaderContext } from "borgo-framework";
import { localizedHead } from "@/lib/head";

export const head = (_: unknown, context: HeadContext): Head => localizedHead("Blog · borgo tasks", context);

// every post of the language, newest first, and where its search index is
export const hydrate = false;
export const prerender = true;

export async function loader({ lang }: LoaderContext<"/[lang]/blog">) {
  const posts = content.getCollection("blog", { lang });
  return {
    posts: posts.map((post) => ({ url: post.url!, title: post.title, date: post.data.date, excerpt: post.excerpt, minutes: post.minutes })),
    search: content.searchIndex("blog", { lang }),
  };
}

type Props = Awaited<ReturnType<typeof loader>>;

export default function Blog({ posts, search }: Props) {
  return (
    <main className="blog" data-search={search}>
      <h1>Blog</h1>
      <ul>
        {posts.map((post) => (
          <li key={post.url}>
            <a href={post.url}>{post.title}</a> <time>{post.date}</time> <span className="minutes">{post.minutes} min</span>
            <p>{post.excerpt}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
