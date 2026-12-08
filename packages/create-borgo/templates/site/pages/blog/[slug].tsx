import { defineCard, notFound, type Head, type LoaderContext } from "borgo-framework";
import { Card } from "@/lib/card";
import { SITE, postBySlug, type Post } from "@/lib/content";
import { serif } from "@/fonts";

export async function loader({ params }: LoaderContext<"/blog/[slug]">) {
  const post = postBySlug(params.slug);
  // a slug no post has is the 404 page, with a 404
  return post ? { post } : notFound();
}

export const head = ({ post }: { post: Post }): Head => ({
  title: `${post.title} · ${SITE.name}`,
  meta: [{ name: "description", content: post.summary }],
});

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
