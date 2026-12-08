import { Image, type Head } from "borgo-framework";
import hero from "@/images/hero.jpg";
import { SITE, posts } from "@/lib/content";

export const head: Head = {
  title: SITE.name,
  meta: [{ name: "description", content: SITE.description }],
};

// no javascript for this page: it is read, not used. The theme toggle in the
// header is an island, and ships alone
export const hydrate = false;
// the same for every reader: rendered once and shared for an hour, one copy
// per theme, by the go front's cache
export const revalidate = 3600;

export default function Home() {
  return (
    <main>
      <section className="hero">
        <h1>{SITE.name}</h1>
        <p className="lede">{SITE.description}</p>
        {/* made at build into AVIF, WebP and JPEG at every width: the browser takes the smallest that fits */}
        <Image src={hero} alt="Hills at dusk, drawn in three colours" sizes="(max-width: 48rem) 100vw, 48rem" priority />
      </section>
      <section aria-labelledby="latest">
        <h2 id="latest">Latest</h2>
        <ul className="posts">
          {posts.map((post) => (
            <li key={post.slug}>
              <a href={`/blog/${post.slug}`}>{post.title}</a>
              <time dateTime={post.date}>{post.date}</time>
              <p>{post.summary}</p>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
