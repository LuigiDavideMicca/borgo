import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { navigate, revalidate } from "../src/index";
import { registerNavigator } from "../src/internal";

// location is what these two read and, with no runtime mounted, what they
// hand the destination to. Merged, not replaced: other files stub their own
type Went = { how: "assign" | "replace" | "reload"; to?: string };
let went: Went[] = [];
const g = globalThis as { location?: unknown };
const before = g.location;

beforeEach(() => {
  went = [];
  g.location = {
    ...((before as object) ?? {}),
    href: "https://app.test/w/acme/rooms?tab=all",
    origin: "https://app.test",
    protocol: "https:",
    host: "app.test",
    assign: (to: string) => went.push({ how: "assign", to }),
    replace: (to: string) => went.push({ how: "replace", to }),
    reload: () => went.push({ how: "reload" }),
  };
  registerNavigator(null);
});

afterEach(() => {
  registerNavigator(null);
  g.location = before;
});

function mounted() {
  const calls: string[] = [];
  registerNavigator({
    navigate: async (to, replace) => void calls.push(`${replace ? "replace" : "push"} ${to.href}`),
    revalidate: async () => void calls.push("revalidate"),
  });
  return calls;
}

describe("navigate", () => {
  test("with the runtime mounted it takes the client's own road, relative to the page", async () => {
    const calls = mounted();
    await navigate("/w/acme/c/7");
    await navigate("search?q=a", { replace: true });
    await navigate(new URL("https://app.test/about#team"));
    expect(calls).toEqual(["push https://app.test/w/acme/c/7", "replace https://app.test/w/acme/search?q=a", "push https://app.test/about#team"]);
    expect(went).toEqual([]);
  });

  // the event that never happens: nothing was mounted - hydrate = false, a
  // static export, a call before hydration. The call still arrives
  test("with no runtime the browser goes there itself", async () => {
    await navigate("/about");
    await navigate("/login", { replace: true });
    expect(went).toEqual([
      { how: "assign", to: "https://app.test/about" },
      { how: "replace", to: "https://app.test/login" },
    ]);
  });

  test("another origin is the browser's, whatever is mounted", async () => {
    const calls = mounted();
    await navigate("https://elsewhere.test/x");
    await navigate("//elsewhere.test/y", { replace: true });
    expect(calls).toEqual([]);
    expect(went).toEqual([
      { how: "assign", to: "https://elsewhere.test/x" },
      { how: "replace", to: "https://elsewhere.test/y" },
    ]);
  });

  test.each(["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,<script>1</script>", "mailto:a@b.c", "file:///etc/passwd"])(
    "%s is refused, mounted or not, and goes nowhere",
    (to) => {
      expect(() => navigate(to)).toThrow("not an http(s) address");
      const calls = mounted();
      expect(() => navigate(to, { replace: true })).toThrow("not an http(s) address");
      expect(calls).toEqual([]);
      expect(went).toEqual([]);
    },
  );

  test("on the server it says what to return instead", () => {
    g.location = undefined;
    expect(() => navigate("/x")).toThrow("redirect(to)");
    expect(() => revalidate()).toThrow("runs in the browser");
  });
});

describe("revalidate", () => {
  test("with the runtime mounted it re-runs the loader in place", async () => {
    const calls = mounted();
    await revalidate();
    expect(calls).toEqual(["revalidate"]);
    expect(went).toEqual([]);
  });

  test("with no runtime the page reloads: the data is fresh either way", async () => {
    await revalidate();
    expect(went).toEqual([{ how: "reload" }]);
  });
});
