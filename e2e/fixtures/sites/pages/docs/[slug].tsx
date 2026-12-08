import { defineCard, useSite, type CardContext, type LoaderContext } from "borgo-framework";
import type { SiteData } from "@/sites";

export async function loader({ params }: LoaderContext<"/docs/[slug]">) {
  return { slug: params.slug };
}

// drawn for the site it is asked for, at that site's origin
export const card = defineCard<{ slug: string }>({
  render: (_, { site }: CardContext) => (
    <div style={{ display: "flex", width: "100%", height: "100%", background: (site!.data as SiteData).color }} />
  ),
  alt: ({ slug }, { site }) => `${(site!.data as SiteData).brand}: ${slug}`,
});

export default function Doc({ slug }: { slug: string }) {
  const site = useSite<SiteData>();
  return (
    <main>
      <h1 id="doc">
        {site.data.name} {slug}
      </h1>
    </main>
  );
}
