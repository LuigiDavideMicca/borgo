import type { Head } from "borgo-framework";

export const head: Head = {
  title: "Home",
  jsonLd: { "@context": "https://schema.org", "@type": "WebSite", name: "client polish", url: "https://example.com/" },
};

export default function Home() {
  return <h1>Home</h1>;
}
