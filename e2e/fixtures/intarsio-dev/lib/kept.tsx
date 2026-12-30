import { keep } from "borgo-framework/keep";

export const Read = keep("read", { revalidate: 3600 }, async (_: object, { api }) => {
  const n = await (api as (route: string) => Promise<number>)("GET /api/read");
  return <p data-testid="read">read {n}</p>;
});
