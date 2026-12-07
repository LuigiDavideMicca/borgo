import type { LoaderContext } from "borgo-framework";

// the visitor's country, read three ways that must agree: the loader's own,
// the api's for the loader's call, and middleware.ts's (a response header).
// e2e/country.e2e.ts sends the header a CDN in front would
export async function loader({ country, api }: LoaderContext) {
  const { country: fromApi } = await api("GET /api/country");
  return { country, api: fromApi };
}

export default function Where({ country, api }: { country: string; api: string }) {
  return (
    <main>
      <h1>Where</h1>
      <p>
        Loader: <strong data-testid="loader-country">{country || "unknown"}</strong>, api:{" "}
        <strong data-testid="api-country">{api || "unknown"}</strong>
      </p>
    </main>
  );
}
