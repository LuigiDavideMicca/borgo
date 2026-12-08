import { describe, expect, test } from "bun:test";
import { withCsp } from "../src/csp";
import { createSecurity } from "../src/util";

// CSP 3: a source list holding a hash (or a nonce) ignores 'unsafe-inline'.
// A hash a page adds next to 'unsafe-inline' therefore takes away every
// inline style attribute (React's style={{}}, theme.ts's color-scheme on
// <html>, <Image>'s blur) - or, in dev, every inline script.
const directive = (policy: string, name: string) =>
  policy.split(";").map((p) => p.trim()).find((p) => p.startsWith(name + " "))!.split(/\s+/).slice(1);
const allowsAllInline = (sources: string[]) =>
  sources.includes("'unsafe-inline'") && !sources.some((s) => /^'(sha(256|384|512)-|nonce-)/.test(s));

const HASH = "'sha256-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG='";

describe("a hash a page adds keeps 'unsafe-inline' working where the policy relies on it", () => {
  test("production style-src: inline style attributes still allowed", () => {
    const policy = withCsp(createSecurity(false)!.policyFor!("n1"), { "style-src": [HASH] });
    expect(allowsAllInline(directive(policy, "style-src"))).toBe(true);
  });
  test("dev script-src: the un-nonced props script still allowed", () => {
    const policy = withCsp(createSecurity(true)!.policyFor!(""), { "script-src": [HASH] });
    expect(allowsAllInline(directive(policy, "script-src"))).toBe(true);
  });
});
