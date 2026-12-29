import { useEffect, useState } from "react";
import { Table, type Item } from "../lib/table";
import { vault } from "../lib/secret";

export function loader() {
  return { items: Array.from({ length: 200 }, (_, i): Item => ({ id: i + 1, name: `item ${(i * 7) % 200}` })), read: vault.length };
}

export default function Home({ items }: { items: Item[] }) {
  "use memo";
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return (
    <main data-ready={ready ? "yes" : "no"}>
      <h1>HOME-0</h1>
      <Table items={items} />
    </main>
  );
}
