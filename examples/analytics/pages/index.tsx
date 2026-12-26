import type { LoaderContext } from "borgo-framework";

type Stat = { path: string; views: number };

// server only: taken out of the browser's bundle like a page of the app's
export async function loader({ api }: LoaderContext) {
  const call = api as unknown as (route: string) => Promise<Stat[] | null>;
  return { stats: (await call("GET /api/analytics/stats")) ?? [], site: process.env.ANALYTICS_SITE ?? "example" };
}

export const head = { title: "Page views" };

export default function Views({ stats, site }: { stats: Stat[]; site: string }) {
  return (
    <div>
      <h1 id="analytics-title">Page views of {site}</h1>
      <table className="analytics-views">
        <tbody>
          {stats.map((stat) => (
            <tr key={stat.path} data-path={stat.path}>
              <td>{stat.path}</td>
              <td>{stat.views}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
