// Writes testdata/query-readings.json: queries as a client may write them, and
// what the render service - URLSearchParams, behind new Request - reads for the
// two names the tests declare. The Go half is held to it (isr_query_test.go),
// and packages/borgo/test/query-readings.test.ts holds the file to this Bun.
export function readings(): { raw: string; id: string | null; page: string | null }[] {
  let seed = 20261230;
  const next = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
  const one = <T>(list: readonly T[]): T => list[next(list.length)]!;
  const names = ["id", "id", "id", "page", "%69d", "i%64", "ID", "id%20", "+id", " id", "id[]", "x", "", "%", "%zz", "p%61ge", "id%3d", "id%00", "\u00efd", "i;d", "$id"];
  const values = ["ada", "bob", "", "a%62c", "a+b", "a%20b", "a%2Bb", "%", "%4", "%zz", "ada;id=bob", "a=b", "=ada", "%E0%A4%A", "%ff", "caf%C3%A9", "caf\u00e9", "a%26id=bob", "a%00", "'ada'", "a\"b", "a|b", "ada/..", "%25", "%2561da", "{a}", "a@b.c,d"];
  const joins = ["&", "&", "&", "&", "&", ";", "&&", "&amp;"];
  const fixed = ["", "id=ada", "id=ada&page=2", "page=2&id=ada", "%69d=bob&id=ada", "id=bob&id=ada", "id=ada&id=bob", "id=bob;id=ada", "x=1&%69d=bob&id=ada", "id", "id=", "&id=ada", "id=ada&", "utm_source=x&id=ada", "?id=bob&id=ada"];
  const made = Array.from({ length: 2000 }, () => {
    let raw = "";
    // (one in three of what a browser writes, in whatever order and number)
    if (next(3) === 0) return Array.from({ length: 1 + next(4) }, () => `${one(["id", "page", "x", "utm_source", "ID"])}=${one(["ada", "", "a%20b", "caf%C3%A9", "a%26id=bob", "%2561da", "ada/..", "a%00", "=ada"])}`).join("&");
    for (let i = 1 + next(4), first = true; i > 0; i--, first = false) raw += (first ? "" : one(joins)) + one(names) + (next(8) ? `=${one(values)}` : "");
    return raw;
  });
  return [...new Set([...fixed, ...made])].map((raw) => {
    const { searchParams } = new URL(new Request(`http://app.example/q?${raw}`).url);
    return { raw, id: searchParams.get("id"), page: searchParams.get("page") };
  });
}

export const text = (): string => `[\n${readings().map((one) => JSON.stringify(one)).join(",\n")}\n]\n`;

if (import.meta.main) await Bun.write(new URL("../testdata/query-readings.json", import.meta.url), text());
