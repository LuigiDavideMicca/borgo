// What a guard reads of a query, against what the front keys a copy on: the Go
// half reads the same file (isr_query_test.go).
import { expect, test } from "bun:test";
import { text } from "../../../scripts/query-readings";

test("the readings the Go half is held to are this Bun's", async () => {
  const kept = (await Bun.file(new URL("../../../testdata/query-readings.json", import.meta.url)).text()).replaceAll("\r\n", "\n");
  expect(kept === text(), "bun scripts/query-readings.ts writes it again").toBe(true);
});
