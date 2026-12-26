// The app test/authz-doors.test.ts asks every door of, and e2e/authz-doors.e2e.ts
// asks through the Go front: written here once, as text, for both. Plain
// TypeScript: Playwright's runner reads this file too.
//
// One subtree per way of closing one, and in each the same things behind the
// door: a page with a loader, an action and a card, an index, a slot with a
// loader, and an interceptor with a loader for a page outside. Each writes a
// line to the file DOORS_LOG names when it runs, and what it returns starts
// with SECRET.

export const SECRET = "PROTECTED-BYTES";

export type Area = "g" | "t" | "l" | "m" | "w";
// how each subtree is closed
export const CLOSED_BY: Record<Area, string> = {
  g: "a layout's guard that redirects",
  t: "a layout's guard that throws",
  l: "a layout's loader that redirects",
  m: "a matcher of middleware.ts",
  w: "a matcher of api/middleware.go",
};
export const AREAS = Object.keys(CLOSED_BY) as Area[];
// the ones the render service itself closes the document of
export const OWN: Area[] = ["g", "t", "l", "m"];

const USER = `function user(request: Request) {
  return /(?:^|;\\s*)user=([a-z]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? null;
}`;

function layoutOf(area: Area): string {
  const frame = `export default function Frame({ children, side, modal }: LayoutProps<() => {}, "side" | "modal">) {
  return (
    <div>
      {children}
      <aside>{side}</aside>
      <div>{modal}</div>
    </div>
  );
}
`;
  if (area === "g") {
    return `import { redirect, type Guard, type LayoutProps } from "borgo-framework";
${USER}
export const guard: Guard = ({ request }) => (user(request) ? undefined : redirect("/login"));
${frame}`;
  }
  if (area === "t") {
    return `import type { Guard, LayoutProps } from "borgo-framework";
${USER}
export const guard: Guard = ({ request }) => {
  if (!user(request)) throw new Error("the session store is down");
};
${frame}`;
  }
  if (area === "l") {
    return `import { redirect, type LayoutProps, type LoaderContext } from "borgo-framework";
${USER}
export async function loader({ request }: LoaderContext) {
  return user(request) ? {} : redirect("/login");
}
${frame}`;
  }
  return `import type { LayoutProps } from "borgo-framework";
${frame}`;
}

export function appFiles(): Record<string, string> {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "doors-scratch", private: true }),
    "style.scss": "body { color: #3d2f24; }\n",
    "lib/doors.ts": `import { appendFileSync } from "node:fs";
// a line for each thing behind a door that ran, and the words its answer starts with
export function ran(what: string): string {
  appendFileSync(process.env.DOORS_LOG!, what + "\\n");
  return "${SECRET} of " + what;
}
`,
    "middleware.ts": `import { next, redirect, type PageMiddleware } from "borgo-framework";
export const matcher = ["/m/:path*"];
export const middleware: PageMiddleware = (request) =>
  /(?:^|;\\s*)user=[a-z]+/.test(request.headers.get("cookie") ?? "") ? next() : redirect("/login");
`,
    "pages/index.tsx": "export default () => <h1>home</h1>;\n",
    "pages/login.tsx": "export default () => <h1>sign in</h1>;\n",
    "pages/_500.tsx": `import { ran } from "../lib/doors";
// the error page is nobody's closed page: its line is read, its words are its own
export async function loader() {
  ran("e500");
  return { note: "broke" };
}
export default () => <h1>something broke</h1>;
`,
    "pages/open/[id].tsx": `import { defineCard, type LoaderContext } from "borgo-framework";
export async function loader({ params }: LoaderContext) {
  return { open: "open " + String(params.id) };
}
export const card = defineCard<{ open: string }>({
  render: () => <div style={{ width: "100%", height: "100%", backgroundColor: "#f3e9d7" }} />,
  alt: ({ open }) => open,
  origin: "https://doors.test",
});
export default function Open({ open }: { open: string }) {
  return <h1>{open}</h1>;
}
`,
    "pages/orgs/[org]/index.tsx": "export default () => <h1>an org</h1>;\n",
  };
  const modalLayout = `import type { LayoutProps } from "borgo-framework";
export default function Frame({ children, modal }: LayoutProps<() => {}, "modal">) {
  return (
    <div>
      {children}
      <div>{modal}</div>
    </div>
  );
}
`;
  const shown = `export default function Over({ secret }: { secret?: string }) {
  return <div role="dialog">{secret}</div>;
}
`;
  // two places outside that open the closed pages over themselves: one with
  // the page's own loader, the other with a loader of the interceptor's
  for (const [dir, origin] of [
    ["pages/pub", "pub"],
    ["pages/(grp)/shelf", "shelf"],
  ] as const) {
    files[`${dir}/_layout.tsx`] = modalLayout;
    // a link to each closed page, for a browser to click
    files[`${dir}/index.tsx`] = `export default () => (
  <main>
    <h1>${origin}</h1>
${OWN.map((area) => `    <a id="to-${area}" href="/${area}/7">${area}</a>`).join("\n")}
  </main>
);
`;
    files[`${dir}/(@modal)/default.tsx`] = "export default () => null;\n";
    for (const area of OWN) {
      files[`${dir}/(@modal)/(..)${area}/[id].tsx`] =
        origin === "pub"
          ? shown
          : `import { ran } from "${"../".repeat(dir.split("/").length + 2)}lib/doors";
export async function loader() {
  return { secret: ran("${origin}>${area}.interceptor") };
}
${shown}`;
    }
  }
  for (const area of AREAS) {
    const dir = `pages/${area}`;
    files[`${dir}/_layout.tsx`] = layoutOf(area);
    files[`${dir}/index.tsx`] = `import { ran } from "../../lib/doors";
export async function loader() {
  return { secret: ran("${area}.index") };
}
export default function Index({ secret }: { secret: string }) {
  return <h1>{secret}</h1>;
}
`;
    files[`${dir}/[id].tsx`] = `import { defineCard } from "borgo-framework";
import { ran } from "../../lib/doors";
export async function loader() {
  return { secret: ran("${area}.page") };
}
export async function action() {
  return { saved: ran("${area}.action") };
}
export const card = defineCard<{ secret: string }>({
  render: () => <div style={{ width: "100%", height: "100%", backgroundColor: "#3d2f24" }} />,
  alt: ({ secret }) => secret,
  origin: "https://doors.test",
});
export default function Page({ secret }: { secret: string }) {
  return <h1>{secret}</h1>;
}
`;
    // a page that asks to be exported: what borgo export does with it is the door
    files[`${dir}/frozen.tsx`] = `import { ran } from "../../lib/doors";
export const prerender = true;
export async function loader() {
  return { secret: ran("${area}.frozen") };
}
export default function Frozen({ secret }: { secret: string }) {
  return <h1>{secret}</h1>;
}
`;
    files[`${dir}/(@side)/default.tsx`] = `import { ran } from "../../../lib/doors";
export async function loader() {
  return { secret: ran("${area}.slot") };
}
export default function Side({ secret }: { secret: string }) {
  return <p>{secret}</p>;
}
`;
    files[`${dir}/(@modal)/default.tsx`] = "export default () => null;\n";
    files[`${dir}/(@modal)/(..)open/[id].tsx`] = `import { ran } from "../../../../lib/doors";
export async function loader() {
  return { secret: ran("${area}.interceptor") };
}
${shown}`;
  }
  return files;
}

// every way of writing "the address I come from", for a navigation into a
// closed page: another subtree, another subtree's params, a language-looking
// prefix, a group, a slot's folder, encoded once and twice, another origin,
// a path with dot segments, a very long one, and nothing
export const FROM_OUTSIDE = (area: Area): string[] => [
  "/pub",
  "/pub/",
  "/pub?x=1",
  "/pub#top",
  "/shelf",
  "/shelf/",
  "/orgs/acme",
  "/orgs/other",
  "/it/pub",
  "/en/shelf",
  "/pub/(@modal)",
  `/pub/(@modal)/(..)${area}/7`,
  "/(grp)/shelf",
  "/(@modal)",
  "/%70ub",
  "/%73helf",
  "%2Fpub",
  "/%2570ub",
  "%252Fshelf",
  "http://127.0.0.1/pub",
  "https://evil.test/shelf",
  "//evil.test/pub",
  "/\\evil.test/pub",
  "\\pub",
  "/pub/../shelf",
  "/pub/%2E%2E/shelf",
  "/x/../../pub",
  `/pub${"/x".repeat(1500)}`,
  `/${"p".repeat(3000)}`,
  `/shelf?${"q=1&".repeat(700)}`,
  " ",
  "/pub\u0000",
  "/",
  `/${area}`,
  `/${area}/7`,
  "/open/1",
];

// every spelling of a closed subtree's own address, for a navigation out of
// it: the interceptor that would answer is code of that subtree
export const SPELLED = (area: Area): string[] => {
  const hex = `%${area.charCodeAt(0).toString(16).toUpperCase()}`;
  return [
    `/${area}`,
    `/${area}/`,
    `/${area}//`,
    `/${area}/7`,
    `/${area}/7/`,
    `/${area}/%37`,
    `/${area}?x=1`,
    `/${area}#h`,
    `/${hex}`,
    `/${hex}/7`,
    `/${hex.toLowerCase()}/`,
    `/${area}/../${area}`,
    `/pub/../${area}`,
    `/${area}/./`,
    `/${area}/%2E/`,
    `/x/%2E%2E/${area}/7`,
    `/${area}/7?${"q=1&".repeat(300)}`,
  ];
};
