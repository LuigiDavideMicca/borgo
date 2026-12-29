import { Card } from "@/lib/kept";
import { Vote } from "@/components/Vote";

export const hydrate = false;

export default function Kept() {
  return (
    <main>
      <h1>Kept</h1>
      <Card name="one" />
      <Vote of="page" />
      <Card name="two" />
      <Card name="one" />
    </main>
  );
}
