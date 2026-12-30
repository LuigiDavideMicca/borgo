// drawn on the server, and broken where window is
export default function BrowserOnly() {
  if (typeof window !== "undefined") throw new Error("only the browser broke");
  return <h1>as the server drew it</h1>;
}
