import { defineCard, type LoaderContext } from "borgo-framework";

export async function loader({ lang }: LoaderContext) {
  return { lang };
}

export const card = defineCard<{ lang: string }>({
  render: () => <div style={{ display: "flex", width: "100%", height: "100%", background: "#b23f25" }} />,
  alt: ({ lang }) => `Luigi Micca (${lang})`,
});

export default function Home({ lang }: { lang: string }) {
  return <h1 id="home">home {lang}</h1>;
}
