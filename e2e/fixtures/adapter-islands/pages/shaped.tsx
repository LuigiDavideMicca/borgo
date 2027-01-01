import { Island } from "borgo-framework";

export const hydrate = false;
// props as somebody else wrote them: a query here, a JSON body or a column elsewhere
export function loader({ request }: { request: Request }) {
  const asked = new URL(request.url).searchParams;
  return { name: asked.get("i") ?? "SaySvelte", client: asked.get("c") ?? "load", given: JSON.parse(asked.get("p") ?? '{"text":"none"}') };
}

export default function Shaped({ name, client, given }: { name: string; client: "load" | "only"; given: any }) {
  return <main><h1>shaped</h1><Island name={name as "SaySvelte"} props={given} client={client} /><Island name="Late" props={{ text: "beside" }} /></main>;
}
