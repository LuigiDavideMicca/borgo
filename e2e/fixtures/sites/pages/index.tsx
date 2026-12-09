import { href, useSite, type Head, type HeadContext, type LoaderContext } from "borgo-framework";
import { useState } from "react";
import type { SiteData } from "@/sites";

// one shared copy per site: the host is in the key
export const revalidate = 60;
export const tags = ["home"];

export async function loader({ site, api }: LoaderContext) {
  const own = await api("GET /api/site");
  return { loaded: site!.id, api: own.site, apiOrigin: own.origin, at: Date.now() };
}

export const head = (_: unknown, { site }: HeadContext): Head => {
  const data = site!.data as SiteData;
  return { title: data.brand, links: [{ rel: "canonical", href: site!.origin + "/" }] };
};

export default function Home({ loaded, api, apiOrigin, at }: { loaded: string; api: string; apiOrigin: string; at: number }) {
  const site = useSite<SiteData>();
  const [clicks, setClicks] = useState(0);
  return (
    <main>
      <h1>{site.data.name}</h1>
      <p id="loaded">{loaded}</p>
      <p id="api">{api}</p>
      <p id="api-origin">{apiOrigin}</p>
      <p id="origin">{site.origin}</p>
      <p id="at">{at}</p>
      <button id="hydrated" onClick={() => setClicks(clicks + 1)}>
        clicked {clicks}
      </button>
      {/* href writes a path and no host: one route table, and the link stays on the site it was read on */}
      <a id="to-docs" href={href("/docs/[slug]", { slug: "intro" })}>
        docs
      </a>
    </main>
  );
}
