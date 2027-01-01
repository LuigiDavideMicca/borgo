import { useTenant, type LoaderContext } from "borgo-framework";
import { can } from "borgo-framework/permissions";

export async function loader({ tenant, session, api }: LoaderContext) {
  return { loaded: tenant.id, user: session ? String(session.name) : "nobody", api: (await api("GET /api/who")).user || "nobody", writes: await can("notes.write") };
}

export default function Account({ loaded, user, api, writes }: { loaded: string; user: string; api: string; writes: boolean }) {
  const { data } = useTenant();
  return (
    <main>
      <h1 id="account">{data.name} account</h1>
      <p id="loaded">{loaded}</p>
      <p id="user">{user}</p>
      <p id="api-user">{api}</p>
      <p id="writes">{String(writes)}</p>
    </main>
  );
}
