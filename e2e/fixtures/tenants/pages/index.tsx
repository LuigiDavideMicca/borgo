import { CsrfField, useTenant, type ActionContext, type Head, type HeadContext, type LoaderContext } from "borgo-framework";
import { useState } from "react";

// one shared copy per tenant, with nothing written here to say so
export const revalidate = "manual";
export const tags = ["home"];

export async function loader({ tenant, api }: LoaderContext) {
  const own = await api("GET /api/who");
  return { loaded: tenant.id, api: own.tenant, paid: own.paid, plan: tenant.data.plan };
}

export async function action({ tenant, api }: ActionContext) {
  return { acted: `${tenant.id} ${(await api("GET /api/who")).tenant}` };
}

export const head = (_: unknown, { tenant, origin }: HeadContext): Head => ({ title: `${tenant.data.name} home`, links: [{ rel: "canonical", href: origin + "/" }] });

export default function Home({ loaded, api, paid, plan, actionData }: { loaded: string; api: string; paid: boolean; plan: string; actionData?: { acted: string } }) {
  const { data, origin } = useTenant();
  const [clicks, setClicks] = useState(0);
  return (
    <main>
      <h1>{data.name}</h1>
      <p id="loaded">{loaded}</p>
      <p id="api">{api}</p>
      <p id="paid">{String(paid)}</p>
      <p id="plan">{plan}</p>
      <p id="origin">{origin}</p>
      <p id="acted">{actionData?.acted}</p>
      <button id="hydrated" onClick={() => setClicks(clicks + 1)}>
        clicked {clicks}
      </button>
      <form method="post">
        <CsrfField />
        <button id="act">act</button>
      </form>
      <a id="to-account" href="/account">
        account
      </a>
      <a id="to-photos" href="/photos">
        photos
      </a>
    </main>
  );
}
