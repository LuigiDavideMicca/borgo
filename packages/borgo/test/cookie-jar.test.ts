// What the browser would send after a page's api calls wrote cookies: the
// table of cases of RFC 6265bis, each with every jar there may be.
import { describe, expect, test } from "bun:test";
import { cookieDate, jarAfter, jarsAfter } from "../src/cookie-jar";

const PAGE = "https://app.example.com/jar/page";
const OLD = "Thu, 01 Jan 1970 00:00:00 GMT";
type Case = [name: string, sent: string, lines: string[], jars: string[], page?: string];

const cases: Case[] = [
  ["a new cookie", "a=1", ["elevate=1; Path=/"], ["a=1; elevate=1"]],
  // path
  ["for another path", "a=1", ["elevate=1; Path=/admin"], ["a=1"]],
  ["for this path", "", ["x=1; Path=/jar"], ["x=1"]],
  ["for this page alone", "", ["x=1; Path=/jar/page"], ["x=1"]],
  ["for a path this one only begins like", "", ["x=1; Path=/ja", "y=1; Path=/jar/pag"], [""]],
  ["for a path that ends in a slash", "", ["x=1; Path=/jar/", "y=1; Path=/jar/page/"], ["x=1"]],
  ["with no path: the page's directory", "", ["x=1"], ["x=1"]],
  ["with no path, seen by nothing above", "", ["x=1", "x=2; Path=/jar"], ["x=2"]],
  ["with a path that is none", "", ["x=1; Path=admin", "x=2; Path=/jar"], ["x=2"]],
  ["the last Path counts", "", ["x=1; Path=/; Path=/admin", "y=1; path=/admin; PATH=/"], ["y=1"]],
  ["one path of two", "", ["x=1; Path=/", "x=2; Path=/jar"], ["x=1; x=2", "x=2; x=1"]],
  // domain
  ["for another domain", "a=1", ["elevate=1; Domain=other.example"], ["a=1"]],
  ["for a domain under this one", "", ["x=1; Domain=eu.app.example.com"], [""]],
  ["for the domain above", "", ["x=1; Path=/; Domain=example.com"], ["x=1"]],
  ["with the dot of old", "", ["x=1; Path=/; Domain=.Example.COM"], ["x=1"]],
  ["for a name that ends like this one", "", ["x=1; Domain=p.example.com"], [""]],
  ["for a whole top level", "", ["x=1; Path=/; Domain=com"], [""]],
  ["for its own name", "", ["x=1; Path=/; Domain=app.example.com"], ["x=1"]],
  ["an empty Domain is none", "", ["x=1; Path=/; Domain="], ["x=1"]],
  ["an address has no domain above", "", ["x=1; Path=/; Domain=0.1"], [""], "https://10.0.0.1/"],
  ["an address is its own", "", ["x=1; Path=/; Domain=10.0.0.1"], ["x=1"], "https://10.0.0.1/"],
  // secure, by the scheme the browser has
  ["Secure over https", "", ["x=1; Path=/; Secure"], ["x=1"]],
  ["Secure over http may be dropped", "", ["x=1; Path=/; Secure"], ["x=1", ""], "http://app.example.com/"],
  ["Secure on this machine", "", ["x=1; Path=/; Secure"], ["x=1"], "http://localhost:3000/"],
  ["SameSite=None without Secure is taken by some", "", ["x=1; Path=/; SameSite=None"], ["x=1", ""]],
  ["SameSite=None with it", "", ["x=1; Path=/; SameSite=None; Secure"], ["x=1"]],
  ["HttpOnly and the rest change nothing", "", ["x=1; Path=/; HttpOnly; SameSite=Strict; Priority=High"], ["x=1"]],
  // prefixes
  ["__Host- whole", "", ["__Host-x=1; Path=/; Secure"], ["__Host-x=1"]],
  ["__Host- without Secure", "", ["__Host-x=1; Path=/"], [""]],
  ["__Host- without a path", "", ["__Host-x=1; Secure"], [""], "https://app.example.com/"],
  ["__Host- with a domain", "", ["__Host-x=1; Path=/; Secure; Domain=app.example.com"], [""]],
  ["__host- in small letters", "", ["__host-x=1; Path=/"], [""]],
  ["__Secure- without Secure", "", ["__Secure-x=1; Path=/"], [""]],
  ["__Secure- with it", "", ["__Secure-x=1; Path=/; Secure"], ["__Secure-x=1"]],
  ["a prefix in a cookie with no name", "", ["=__Host-x=1; Path=/; Secure"], [""]],
  // how long
  ["Max-Age of nothing", "", ["x=1; Path=/", "x=; Path=/; Max-Age=0"], [""]],
  ["Max-Age below nothing", "", ["x=1; Path=/", "x=2; Path=/; Max-Age=-5"], [""]],
  ["Expires in the past", "", ["x=1; Path=/", `x=; Path=/; Expires=${OLD}`], [""]],
  ["Max-Age goes before Expires", "", [`x=1; Path=/; Max-Age=60; Expires=${OLD}`], ["x=1"]],
  ["a Max-Age that is no number", "", [`x=1; Path=/; Max-Age=0s`, "y=1; Path=/; Max-Age=+0"], ["x=1; y=1"]],
  ["an Expires that is no date", "", ["x=1; Path=/; Expires=yesterday"], ["x=1"]],
  // which one is deleted
  ["deleted at another path", "kid=1", ["kid=; Path=/admin; Max-Age=0"], ["kid=1"]],
  ["deleted at another domain", "kid=1", ["kid=; Domain=other.example; Max-Age=0"], ["kid=1"]],
  ["deleted beside the one just written", "", ["x=1; Path=/", "x=; Path=/jar; Max-Age=0"], ["x=1"]],
  ["deleted for the domain, written for the host", "", ["x=1; Path=/", "x=; Path=/; Domain=app.example.com; Max-Age=0"], ["x=1"]],
  // of what the browser sent, only the browser knows
  ["deleted, and it may be another", "kid=1; a=1", ["kid=; Path=/; Max-Age=0"], ["a=1", "kid=1; a=1"]],
  ["written over, or beside", "kid=1", ["kid=2; Path=/"], ["kid=2", "kid=1; kid=2"]],
  ["beside, in either order", "kid=1", ["kid=2; Path=/jar"], ["kid=2", "kid=1; kid=2", "kid=2; kid=1"]],
  ["written twice is the same twice", "kid=1", ["kid=2; Path=/", "kid=3; Path=/"], ["kid=3", "kid=1; kid=3"]],
  ["a prefix leaves no doubt", "__Host-kid=1", ["__Host-kid=2; Path=/; Secure"], ["__Host-kid=2"]],
  ["__Secure- leaves it", "__Secure-kid=1", ["__Secure-kid=2; Path=/; Secure"], ["__Secure-kid=2", "__Secure-kid=1; __Secure-kid=2"]],
  ["borgo's own is one cookie", "a=1; borgo_session=old", ["borgo_session=new; Path=/; HttpOnly"], ["a=1; borgo_session=new"]],
  ["signed out", "borgo_session=old; a=1", ["borgo_session=; Path=/; Max-Age=0"], ["a=1"]],
  ["one of two was planted", "borgo_session=x; borgo_session=y", ["borgo_session=new; Path=/"], ["borgo_session=new; borgo_session=y", "borgo_session=x; borgo_session=new"]],
  ["more than anybody can try", "a=1; b=1; c=1; d=1", ["a=2; Path=/", "b=2; Path=/", "c=2; Path=/", "d=2; Path=/"], []],
  // what is no cookie
  ["a control character", "a=1", ["x=\u0001; Path=/"], ["a=1"]],
  ["nothing at all", "a=1", ["; Path=/", "=; Path=/"], ["a=1"]],
  ["too long", "", [`x=${"y".repeat(4096)}; Path=/`], [""]],
  ["an attribute too long is not read", "", [`x=1; Path=/${"y".repeat(1100)}`], ["x=1"]],
  ["a value with an equals sign", "", ["x=a=b; Path=/"], ["x=a=b"]],
  ["no name", "", ["x; Path=/"], ["x"]],
];

describe("every jar the browser may hold", () => {
  for (const [name, sent, lines, jars, page] of cases) {
    test(name, () => {
      expect(jarsAfter(sent, lines, new URL(page ?? PAGE)).sort()).toEqual([...jars].sort());
      // an api call carries one of them, but for a name sent twice, which go
      // has just settled
      if (jars.length && !name.includes("planted")) expect(jars).toContain(jarAfter(sent, lines, new URL(page ?? PAGE)));
    });
  }
});

test("a cookie's date is read as browsers read it", () => {
  const read = (text: string) => {
    const at = cookieDate(text);
    return at === null ? null : new Date(at).toISOString();
  };
  expect(read(OLD)).toBe("1970-01-01T00:00:00.000Z");
  expect(read("Wed, 09-Jun-21 10:18:14 GMT")).toBe("2021-06-09T10:18:14.000Z");
  expect(read("Wed Jun  9 10:18:14 2021")).toBe("2021-06-09T10:18:14.000Z");
  expect(read("09 june 99 1:2:3")).toBe("1999-06-09T01:02:03.000Z");
  // Date.parse would take this one, in the zone of the machine
  expect(read("2021-06-09")).toBeNull();
  for (const wrong of ["", "yesterday", "31 Feb 2021 00:00:00", "01 Jan 1600 00:00:00", "01 Jan 2021 24:00:00", "01 Jan 2021 00:60:00", "Jan 2021 00:00:00"]) expect([wrong, read(wrong)]).toEqual([wrong, null]);
});

const SITE = new URL("https://site.test/");

test("more jars than can be told apart are none at all, never the first of them", () => {
  // three cookies a client sends seven times each, each written over once: 9 * 9 * 9
  const sent = ["x", "y", "z"].flatMap((name) => Array.from({ length: 7 }, (_, i) => `${name}=${i}`)).join("; ");
  expect(jarsAfter(sent, ["x=new; Path=/", "y=new; Path=/", "z=new; Path=/"], SITE)).toEqual([]);
  // and more than are asked about, below that
  expect(jarsAfter(sent, ["x=new; Path=/", "y=new; Path=/"], SITE)).toEqual([]);
  expect(jarsAfter("x=1", ["x=new; Path=/"], SITE)).toHaveLength(2);
});

test("a name sent thousands of times is not worked through", () => {
  const many = Array.from({ length: 3000 }, (_, i) => `kid=${i}`).join("; ");
  // what is done, not how long it takes: walks over a list that long
  let walks = 0;
  const { map, filter } = Array.prototype;
  const counted = <F extends (...args: any[]) => unknown>(real: F) =>
    function (this: unknown[], ...args: any[]) {
      if (this.length > 1000) walks++;
      return real.apply(this, args);
    };
  Array.prototype.map = counted(map) as typeof map;
  Array.prototype.filter = counted(filter) as typeof filter;
  let jars: string[];
  try {
    jars = jarsAfter(many, ["kid=x; Path=/"], SITE);
  } finally {
    Array.prototype.map = map;
    Array.prototype.filter = filter;
  }
  expect(jars).toEqual([]);
  expect(walks).toBeLessThan(10);
  expect(jarAfter(many, ["kid=x; Path=/"], SITE)).toBe("kid=x");
});
