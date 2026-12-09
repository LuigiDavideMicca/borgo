import { defineCard } from "borgo-framework";
import { serif } from "@/fonts";
import { SITE } from "@/lib/content";

// The image a link to a page unfolds into, on a social network or in a chat:
// 1200 by 630, drawn by the site itself from this JSX, in the site's own
// font. Only flexbox and inline styles: what the card renderer draws.
export function Card({ eyebrow, title }: { eyebrow: string; title: string }) {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 80,
        boxSizing: "border-box",
        backgroundColor: "#f7f0e3",
        color: "#3d2f24",
        fontFamily: serif.family,
      }}
    >
      <div style={{ display: "flex", fontSize: 30, letterSpacing: 4, textTransform: "uppercase", color: "#a8542f" }}>{eyebrow}</div>
      <div style={{ display: "flex", fontSize: title.length > 40 ? 64 : 84, lineHeight: 1.1 }}>{title}</div>
      <div style={{ display: "flex", fontSize: 28, color: "#6b5a4c" }}>{SITE.name}</div>
    </div>
  );
}

// the pages without a card of their own, by their address
const TITLES: Record<string, string> = {
  "/": SITE.description,
  "/about": "About this site",
  "/blog": "Every post",
};

// the default card of every page, from the root layout: a page that knows
// better - a post - exports its own
export const layoutCard = defineCard<{ here: string }>({
  render: ({ here }) => <Card eyebrow={SITE.name} title={TITLES[here] ?? SITE.name} />,
  alt: ({ here }) => TITLES[here] ?? SITE.name,
  fonts: [serif],
});
