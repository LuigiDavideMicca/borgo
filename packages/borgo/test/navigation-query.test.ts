import { expect, test } from "bun:test";
import file from "./fixtures/navigation-query.json";

// the other half of TestQueryNameReadsAsTheRenderServiceDoes (navigation_test.go), which holds the front and the proxy to
// the same table: here, what the render service reads of what it is sent
test("the render service reads the name in a query as the front does, however it is spelled", () => {
  expect(file.cases.length).toBeGreaterThan(30);
  for (const [raw, sent, name] of file.cases) {
    const url = new URL("http://render/?" + (sent ?? raw));
    expect([raw, url.searchParams.get("__borgo") ?? ""]).toEqual([raw, name]);
  }
});
