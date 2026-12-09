import { defineCard, notFound, type Head, type HeadContext, type LoaderContext } from "borgo-framework";
import { Card } from "@/lib/card";
import { SITE, postBySlug, type Post } from "@/lib/content";
import { pageHead } from "@/lib/head";
import { serif } from "@/fonts";

export async function loader({ params }: LoaderContext<"/blog/[slug]">) {
  const post = postBySlug(params.slug);
  // a slug no post has is the 404 page, with a 404
  return post ? { post } : notFound();
}

export const head = ({ post }: { post: Post }, context: HeadContext): Head => pageHead(`${post.title} · ${SITE.name}`, post.summary, context);

// the post's own card, in place of the layout's: its title, drawn from the
// props the loader returned, at /og/blog/<slug>.png
export const card = defineCard<{ post: Post }>({
  render: ({ post }) => <Card eyebrow={post.date} title={post.title} />,
  alt: ({ post }) => post.title,
  fonts: [serif],
});

export const hydrate = false;
export const revalidate = 3600;

export default function PostPage({ post }: { post: Post }) {
  return (
    <main className="prose">
      <p className="eyebrow">
        <time dateTime={post.date}>{post.date}</time>
      </p>
      <h1>{post.title}</h1>
      {post.body.map((paragraph, i) => (
        <p key={i}>{paragraph}</p>
      ))}
      <p>
        <a href="/blog">All posts</a>
      </p>
    </main>
  );
}
