import { sans } from "@/fonts";

// the frame every card of the example is drawn in; e2e/cards.e2e.ts reads what comes out
export function CardFrame({ kicker, title }: { kicker: string; title: string }) {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 72,
        boxSizing: "border-box",
        backgroundColor: "#f3e9d7",
        color: "#2b2420",
        fontFamily: sans.family,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 24, fontSize: 32 }}>
        <img src="/logo.svg" width={96} height={96} />
        <span>{kicker}</span>
      </div>
      <div style={{ display: "flex", fontSize: 72, fontWeight: 700, lineHeight: 1.1 }}>{title}</div>
    </div>
  );
}
