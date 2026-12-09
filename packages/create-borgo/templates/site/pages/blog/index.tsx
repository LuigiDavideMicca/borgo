import type { Head, HeadContext } from "borgo-framework";
import { SITE, posts } from "@/lib/content";
import { pageHead } from "@/lib/head";

export const head = (_props: unknown, context: HeadContext): Head =>
  pageHead(`Blog · ${SITE.name}`, `Every post of ${SITE.name}, newest first.`, context);

export const hydrate = false;
export const revalidate = 3600;

export default function Blog() {
  return (
    <main>
      <h1>Blog</h1>
      <ul className="posts">
        {posts.map((post) => (
          <li key={post.slug}>
            <a href={`/blog/${post.slug}`}>{post.title}</a>
            <time dateTime={post.date}>{post.date}</time>
            <p>{post.summary}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
