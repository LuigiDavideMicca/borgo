import type { LoaderContext } from "borgo-framework";

export const hydrate = false;
export const loader = ({ api }: LoaderContext) => ({ api: api as unknown as (route: string) => Promise<number> });

async function Write({ api }: { api: (route: string) => Promise<number> }) {
  return <p data-testid="write">write {await api("POST /api/write")}</p>;
}

export default function Writes({ api }: { api: (route: string) => Promise<number> }) {
  return (
    <main>
      <Write api={api} />
    </main>
  );
}
