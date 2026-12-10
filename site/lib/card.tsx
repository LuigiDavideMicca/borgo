import { defineCard } from "borgo-framework";
import { serif } from "@/fonts";

// The card a link to a page of this site unfolds into: the crest on the left,
// and on the right what the page is. Drawn by the site itself (satori and
// resvg), in the site's own Newsreader, with the colours of style.scss.
const PAPER = "#fbf6ec";
const INK = "#2b2420";
const INK_2 = "#5a4d43";
const ACCENT = "#a8542f";
const TERRACOTTA = "#c06b45";

export type CardText = { eyebrow: string; title: string; sub: string; home?: boolean };

export function Card({ eyebrow, title, sub, home }: CardText) {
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
        backgroundImage: `radial-gradient(circle at 100% 100%, #ead2b4 0%, #f1e3cc 32%, ${PAPER} 62%)`,
        fontFamily: serif.family,
        color: INK,
      }}
    >
      <div style={{ display: "flex", flexShrink: 0, borderRadius: 150, boxShadow: "0 18px 30px rgba(120, 70, 30, 0.28)" }}>
        <img src="/logo.svg" width={300} height={300} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", marginLeft: 64, flex: 1 }}>
        <div style={{ display: "flex", fontSize: 26, letterSpacing: 6, color: ACCENT, textTransform: "uppercase" }}>{eyebrow}</div>
        {home ? (
          <div style={{ display: "flex", flexWrap: "wrap", fontSize: 68, lineHeight: 1.08, marginTop: 18 }}>
            <span>The React framework you host{" "}</span>
            <span style={{ fontStyle: "italic", color: TERRACOTTA }}>yourself</span>
            <span>.</span>
          </div>
        ) : (
          <div style={{ display: "flex", fontSize: size, lineHeight: 1.08, marginTop: 18 }}>{title}</div>
        )}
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
  "/": { title: "The React framework you host yourself.", sub: "React pages on Bun. API routes in Go. Typed end to end.", home: true },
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
    return page?.home || !page ? "borgo: the React framework you host yourself" : `borgo: ${page.title}`;
  },
  fonts: [serif],
  revalidate: 86400,
});
