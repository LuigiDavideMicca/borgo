import { defineCard, type LoaderContext } from "borgo-framework";

export async function loader({ params }: LoaderContext<"/[lang]/work/[slug]">) {
  return { slug: params.slug };
}

export const card = defineCard<{ slug: string }>({
  render: () => <div style={{ display: "flex", width: "100%", height: "100%", background: "#1d1d1b" }} />,
  alt: ({ slug }) => `case study: ${slug}`,
});

export default function Work({ slug }: { slug: string }) {
  return <h1 id="work">{slug}</h1>;
}
