import { Suspense } from "react";
import { Fails } from "@/components/Fails";

export const hydrate = false;

export default function Broken() {
  return (
    <main>
      <Suspense fallback={<p data-testid="instead">instead</p>}>
        <Fails />
      </Suspense>
    </main>
  );
}
