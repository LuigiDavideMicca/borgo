import { defineCard } from "borgo-framework";
import { display } from "@/fonts";

// The card a link to a page of this site unfolds into: the crest on the left,
// and on the right what the page is. Drawn by the site itself (satori and
// resvg), in the site's own Funnel Display, with the colours of style.scss.
const PAPER = "#c4e0ea";
const INK = "#0d2326";
const INK_2 = "#24464b";

export type CardText = { eyebrow: string; title: string; sub: string };

export function Card({ eyebrow, title, sub }: CardText) {
  const size = title.length > 60 ? 54 : title.length > 34 ? 64 : 76;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        padding: "0 80px",
        boxSizing: "border-box",
        backgroundColor: PAPER,
        fontFamily: display.family,
        color: INK,
      }}
    >
      <div style={{ display: "flex", flexShrink: 0, borderRadius: 150, boxShadow: "0 18px 30px rgba(13, 35, 38, 0.24)" }}>
        <img src="/logo.svg" width={300} height={300} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", marginLeft: 64, flex: 1 }}>
        <div style={{ display: "flex", fontSize: 28, fontWeight: 600, color: INK_2 }}>{eyebrow}</div>
        <div style={{ display: "flex", fontSize: size, fontWeight: 600, letterSpacing: -2, lineHeight: 1.04, marginTop: 18 }}>{title}</div>
        <div style={{ display: "flex", fontSize: 30, color: INK_2, marginTop: 28, lineHeight: 1.3 }}>{sub}</div>
      </div>
    </div>
  );
}

// a line that fits the card: a description longer than two lines is cut at a word
export function clip(words: string, most = 120): string {
  // the docs open with "What this covers:", which says nothing on a card
  const text = words.replace(/^What this covers:\s*/, "").replace(/^./, (c) => c.toUpperCase());
  if (text.length <= most) return text;
  const cut = text.slice(0, most);
  return `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

// the pages that are not docs, by their address
const PAGES: Record<string, Omit<CardText, "eyebrow">> = {
  "/": { title: "Finished pages, with live pieces set in.", sub: "borgo: a React framework with a Go server inside, on a machine of yours." },
  "/docs": { title: "The documentation", sub: "From a first page to a deployed app, with the reasoning behind each choice." },
  "/benchmarks": { title: "Benchmarks, biases up front", sub: "Every scenario, including the ones borgo does not win." },
  "/changelog": { title: "Every release", sub: "What changed in each version of borgo, and why." },
  "/showcase": { title: "Built with borgo", sub: "piazza: a whole team chat, on one small server." },
  "/privacy": { title: "Privacy", sub: "No cookie to read, a visit count that keeps no IP address, and an access log kept for a month." },
};

// the default card of every page, from the root layout: a page that knows
// better (a page of the docs) exports its own
export const layoutCard = defineCard<{ here: string }>({
  render: ({ here }) => {
    const page = PAGES[here] ?? { title: "borgo", sub: "The self-hosted React framework" };
    return <Card eyebrow="borgo" {...page} />;
  },
  alt: ({ here }) => {
    const page = PAGES[here];
    return page ? `borgo: ${page.title}` : "borgo: the self-hosted React framework";
  },
  fonts: [display],
  revalidate: 86400,
});
