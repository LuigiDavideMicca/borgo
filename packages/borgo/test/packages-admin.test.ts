import { afterAll, describe, expect, test } from "bun:test";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { registerCsrf } from "../src/internal";
import { PackagesAdmin } from "../src/index";

registerCsrf({
  createElement: React.createElement,
  createContext: React.createContext,
  useContext: React.useContext,
  useSyncExternalStore: React.useSyncExternalStore,
});
afterAll(() => registerCsrf(null));

const entries = [
  { package: "cms", label: "Content", href: "/admin/cms", role: "editor" },
  { package: "stats", label: "Views", href: "/analytics" },
  { package: "bad", label: "Elsewhere", href: "//evil.example/x" },
  { package: "bad", label: "Script", href: "javascript:alert(1)" },
];
const html = (props: Omit<Parameters<typeof PackagesAdmin>[0], "entries">) => renderToString(React.createElement(PackagesAdmin, { entries, ...props }));

describe("<PackagesAdmin>", () => {
  test("draws the entries that ask for no role, as links of the app alone", () => {
    const out = html({});
    expect(out).toBe('<nav aria-label="Packages" data-borgo-packages-admin=""><ul><li data-package="stats"><a href="/analytics">Views</a></li></ul></nav>');
  });

  test("an entry for a role is drawn for a visitor who holds it", () => {
    expect(html({ roles: "editor" })).toContain('<li data-package="cms"><a href="/admin/cms">Content</a></li>');
    expect(html({ roles: ["admin"] })).not.toContain("/admin/cms");
    expect(html({ roles: ["admin", "editor"], className: "side", label: "Admin" })).toStartWith('<nav class="side" aria-label="Admin"');
  });

  test("an address that is not a path of the app is never a link, and nothing left draws nothing", () => {
    const out = html({ roles: ["editor"] });
    expect(out).not.toContain("evil.example");
    expect(out).not.toContain("javascript:");
    expect(renderToString(React.createElement(PackagesAdmin, { entries: entries.slice(2) }))).toBe("");
  });
});
