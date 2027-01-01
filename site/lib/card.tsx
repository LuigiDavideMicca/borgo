import { defineCard } from "borgo-framework";
import { display } from "@/fonts";
import { cypress, piece, seeded, town, type House } from "@/lib/inlay";

// The card a link to a page of this site unfolds into: what the page is, and
// under it a street of the village, cut by the same saw (lib/inlay.ts). Drawn
// by the site itself (satori and resvg), in the site's own Funnel Display.
const SKY = "#c4e0ea";
const INK = "#0d2326";
const INK_2 = "#24464b";

// a card has no style sheet: the woods of style.scss by day, as plain colours
const WOOD: Record<string, string> = {
  w: "#f7eedf", d: "#dcc9ae", r: "#df6340", q: "#b84a27", y: "#ffcb3d", z: "#ee9d0b", b: "#5b82e4", c: "#2c57c9", i: "#1b4149", t: "#174e46", v: "#29705f", k: "#17555a", n: "#3b9180",
};
const STREET = (() => {
  const rnd = seeded(515);
  const row: House[] = [
    { x: 24, y: 150, w: 66, h: 64, door: true }, { x: 148, y: 150, w: 44, h: 104, roof: "point", windows: [2, 1] }, { x: 226, y: 150, w: 72, h: 52, kind: "code", door: true, windows: [0, 0] },
    { x: 350, y: 150, w: 64, h: 78, door: true }, { x: 520, y: 150, w: 76, h: 56, door: true, windows: [1, 2] }, { x: 650, y: 150, w: 56, h: 80, kind: "kept" },
    { x: 752, y: 150, w: 70, h: 54, door: true }, { x: 940, y: 150, w: 42, h: 96, roof: "point", windows: [2, 1] }, { x: 1018, y: 150, w: 72, h: 60, door: true },
  ];
  let o = "";
  for (let i = 0, x = -40; x < 1240; i++, x += 94) o += piece(i % 3 === 1 ? "n" : "k", 0, [[x, 126], [x + 94, 126], [x + 60, 190], [x - 34, 190]]);
  o += town(rnd, row).join("");
  for (const [x, h] of [[468, 92], [492, 64], [880, 84], [1150, 90]] as const) o += cypress(x, 156, h);
  // the grain is too fine for a picture this small: the pieces alone
  return [...o.matchAll(/<path class="(\w) a\d+" d="([^"]*)"/g)].map(([, wood, d], i) => <path key={i} d={d} fill={WOOD[wood!]} />);
})();

export type CardText = { eyebrow: string; title: string; sub: string };

export function Card({ eyebrow, title, sub }: CardText) {
  const size = title.length > 60 ? 62 : title.length > 34 ? 74 : 88;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        backgroundColor: SKY,
        fontFamily: display.family,
        color: INK,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", height: 440, padding: "0 72px" }}>
        <div style={{ display: "flex", alignItems: "center", fontSize: 32, fontWeight: 600, color: INK_2 }}>
          <img src="/logo.svg" width={60} height={60} style={{ marginRight: 18 }} />
          {eyebrow}
        </div>
        <div style={{ display: "flex", fontSize: size, fontWeight: 600, letterSpacing: -2.5, lineHeight: 1.02, maxWidth: 940, marginTop: 16 }}>{title}</div>
        <div style={{ display: "flex", fontSize: 31, color: INK_2, marginTop: 24, lineHeight: 1.3 }}>{sub}</div>
      </div>
      <svg viewBox="0 0 1200 190" width={1200} height={190}>
        {STREET}
      </svg>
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
  "/": { title: "Finished pages, with live pieces set in.", sub: "A React framework with a Go server inside, on your own machine." },
  "/docs": { title: "The documentation", sub: "From a first page to a deployed app, with the reasoning behind each choice." },
  "/new-in-2": { title: "New in 2.0", sub: "An engine of our own, and what it makes possible. Most of it can be tried on the page." },
  "/intarsio": { title: "Intarsio, step by step", sub: "How borgo draws a finished page and sets the live pieces into it." },
  "/benchmarks": { title: "Benchmarks, biases up front", sub: "Every scenario and every row, whoever wins it." },
  "/changelog": { title: "Every release", sub: "What changed in each version of borgo, and why." },
  "/showcase": { title: "Built with borgo", sub: "piazza: a whole team chat, on one small server." },
  "/privacy": { title: "Privacy", sub: "No cookie to read, a visit count that keeps no IP address, and an access log kept for a month." },
};

// the default card of every page, from the root layout: a page that knows
// better (a page of the docs) exports its own
export const layoutCard = defineCard<{ here: string }>({
  render: ({ here }) => {
    const page = PAGES[here] ?? { title: "borgo", sub: "A React framework with a Go server inside" };
    return <Card eyebrow="borgo" {...page} />;
  },
  alt: ({ here }) => {
    const page = PAGES[here];
    return page ? `borgo: ${page.title}` : "borgo: a React framework with a Go server inside";
  },
  fonts: [display],
  revalidate: 86400,
});
