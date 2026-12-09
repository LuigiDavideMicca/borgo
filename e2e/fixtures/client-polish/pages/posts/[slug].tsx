import type { Head, LoaderContext } from "borgo-framework";

export async function loader({ params }: LoaderContext<"/posts/[slug]">) {
  // a title from data, holding what would end a script written carelessly
  return { slug: params.slug, title: `Post ${params.slug} </script><script>window.__owned=1</script> & <!-- more` };
}

type Props = Awaited<ReturnType<typeof loader>>;

export const head = ({ title, slug }: Props): Head => ({
  title: `Post ${slug}`,
  jsonLd: [
    { "@context": "https://schema.org", "@type": "BlogPosting", headline: title },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [{ "@type": "ListItem", position: 1, name: slug }],
    },
  ],
});

export default function Post({ slug }: Props) {
  return <h1>Post {slug}</h1>;
}
