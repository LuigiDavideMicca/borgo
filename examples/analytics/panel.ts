// The dev panel of the example package: the views collected so far, read from
// the package's own route. Runs in the browser, under borgo dev alone.
export default async function panel(root: HTMLElement): Promise<void> {
  const answer = await fetch("/api/analytics/stats");
  const stats = (answer.ok ? await answer.json() : []) as Array<{ path: string; views: number }>;
  const list = document.createElement("ul");
  list.id = "analytics-panel";
  for (const stat of stats ?? []) {
    const item = document.createElement("li");
    item.textContent = `${stat.path}: ${stat.views}`;
    list.append(item);
  }
  if (!list.children.length) list.textContent = "no view collected yet";
  root.append(list);
}
