import { Island } from "borgo-framework";
import { keep, live } from "borgo-framework/keep";

export const Read = keep("read", { revalidate: 3600 }, async (_: object, { api }) => {
  const n = await (api as (route: string) => Promise<number>)("GET /api/read");
  return <p data-testid="read">read {n}</p>;
});

// drawn for each visitor on a page that is kept: `borgo dev` keeps nothing, and draws it in its place
export const Hello = live("hello", { fallback: <i>nobody yet</i> }, ({ word }: { word: string }, { session, lang }) => (
  <b data-testid="hello">
    {word} {(session as { name?: string } | null)?.name ?? "nobody"} {String(lang)}
  </b>
));
export const Late = live("late", { fallback: <i>not yet</i> }, async (_: object, { api, can }) => {
  await Bun.sleep(150);
  const n = await (api as (route: string) => Promise<number>)("GET /api/read");
  return (
    <div data-testid="late-part">
      late {n} {String(await can("page.read"))}
      <Island name="Tick" props={{ start: 5 }} />
      <ul>
        {["no key", "nor here"].map((one) => (
          <li>{one}</li>
        ))}
      </ul>
    </div>
  );
});
