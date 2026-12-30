import { Suspense } from "react";
import { Clicks } from "@/components/Clicks";

export const hydrate = false;

async function Late() {
  await new Promise((done) => setTimeout(done, 30));
  return <p data-testid="late">late</p>;
}

export default function Page() {
  return (
    <main>
      <Clicks label="clicks" />
      <Suspense fallback={<p>wait</p>}>
        <Late />
      </Suspense>
    </main>
  );
}
