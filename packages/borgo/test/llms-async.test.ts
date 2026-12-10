import { expect, test } from "bun:test";
import { defineLlms } from "../src/llms";
import { siteFileRoutes, type SiteFiles } from "../src/metadata-routes";

// sections could wait for the api or a file, and the three lines above them
// could not: a summary that names the version read from a package.json had
// to be read at the top of the module, for every site at once
const context = { api: {} as never, apiUrl: "http://127.0.0.1:1/api" };
const routes = [{ pattern: "/" }];
const answer = async (files: SiteFiles, path: string) => {
  const res = await siteFileRoutes(files).match(path)!(context);
  return { status: res.status, body: await res.text() };
};
const later = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 1));

test("title, summary and details may each be async, as sections is", async () => {
  const llms = defineLlms({
    origin: "https://example.com",
    title: async () => later("Borgo"),
    summary: () => later("Version 1.4.1, read when the file is asked for."),
    details: async () => later("Read Getting started first."),
    sections: async () => later([{ title: "Docs", links: [{ title: "Start", url: "/docs/start" }] }]),
    full: true,
  });
  const got = await answer({ routes, llms }, "/llms.txt");
  expect(got.body).toBe(
    ["# Borgo", "", "> Version 1.4.1, read when the file is asked for.", "", "Read Getting started first.", "", "## Docs", "", "- [Start](https://example.com/docs/start)", ""].join("\n"),
  );
  expect((await answer({ routes, llms }, "/llms-full.txt")).body).toStartWith("# Borgo\n\n> Version 1.4.1");
});

test("what an async summary resolves to is refused as the string would have been", async () => {
  const llms = defineLlms({ origin: "https://example.com", title: "Borgo", summary: async () => "one\ntwo", sections: [] });
  await expect(answer({ routes, llms }, "/llms.txt")).rejects.toThrow("summary has a line break");
  const untitled = defineLlms({ origin: "https://example.com", title: async () => "", sections: [] });
  await expect(answer({ routes, llms: untitled }, "/llms.txt")).rejects.toThrow("title is empty");
});
