import type { Head } from "borgo-framework";
import { useState } from "react";
import { onClientError, onServerError, type LoaderContext } from "borgo-framework";

// A page that can be made to fail, to show what happens when one does: the
// boundary borgo renders every page in catches it, the layout around it
// stays, and this page says what it shows instead.
export const head: Head = { title: "Fragile · borgo tasks", lang: "en-GB", meta: [{ property: "og:title", content: "Fragile · borgo tasks" }, { property: "og:image", content: "https://example.com/preview.png" }], links: [{ rel: "canonical", href: "https://tasks.example/fragile" }, { rel: "alternate", hreflang: "en-GB", href: "https://tasks.example/fragile" }, { rel: "stylesheet", href: "/never.css" }] };

// told of every error the browser side meets: here it only keeps count,
// where an app would send it to whatever collects errors
if (typeof window !== "undefined") {
  onClientError((error) => {
    const seen = ((window as unknown as { __clientErrors?: string[] }).__clientErrors ??= []);
    seen.push(error instanceof Error ? error.message : String(error));
  });
}

// and the same for what fails while a page is rendered on the server: the
// log line and the 500 page are borgo's, the collector is the app's
const failedOnServer: string[] = [];
onServerError((error) => {
  failedOnServer.push(error instanceof Error ? error.message : String(error));
});

export async function loader({ request }: LoaderContext) {
  if (new URL(request.url).searchParams.has("fail")) throw new Error("the loader gave way");
  return { failedOnServer: failedOnServer.length };
}

export function ErrorBoundary({ error, reset }: { error: unknown; reset: () => void }) {
  return (
    <main role="alert">
      <h1>That broke</h1>
      <p data-testid="broke">{error instanceof Error ? error.message : "unknown"}</p>
      <button type="button" data-testid="again" onClick={reset}>
        Try again
      </button>
    </main>
  );
}

function Shelf({ broken }: { broken: boolean }) {
  if (broken) throw new Error("the shelf gave way");
  return <p data-testid="shelf">The shelf holds.</p>;
}

export default function Fragile({ failedOnServer }: { failedOnServer: number }) {
  const [broken, setBroken] = useState(false);
  return (
    <main>
      <h1>Fragile</h1>
      <Shelf broken={broken} />
      <p>
        Failures the server reported: <span data-testid="server-failures">{failedOnServer}</span>
      </p>
      <button type="button" data-testid="break" onClick={() => setBroken(true)}>
        Lean on it
      </button>
    </main>
  );
}
