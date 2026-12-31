// Every measured figure of the pages that are written by hand, in this one
// file: measure again, change it here, and the home, "New in 2.0" and
// "Intarsio" say the new one. The figures of /benchmarks are not here: they are
// read from bench/results (lib/bench.ts).

/** one page of the benchmark app, drawn by react-dom/server and by Intarsio: docs/performance.md, "The page renderer" */
export const ENGINE = {
  day: "24 December 2026",
  connections: 64,
  rounds: 27,
  // pages a second, and what the median visitor waits, in milliseconds; the
  // lowest and the highest round beside each
  pages: { react: 2856, intarsio: 4748, reactRange: [1732, 3255], intarsioRange: [2103, 5314] },
  wait: { react: 20.5, intarsio: 12.0, reactRange: [19.2, 32.2], intarsioRange: [11.2, 19.4] },
  // the slowest visitor in a hundred, milliseconds
  p99: { react: 49.8, intarsio: 37.0 },
  // at half the load react-dom/server can carry, the slowest request in a thousand
  halfLoad: { react: 26.0, intarsio: 26.1 },
  machine: "an i7-1165G7 laptop with 32 GB, Windows 11, Bun 1.5.0, React 19.3.1",
} as const;

/** the sites a home page is compared with: one run each, 1440 x 900, an empty cache, on the day below */
export const HOMES_DAY = "30 December 2026";
export type Home = {
  name: string;
  /** kB transferred until the page has loaded, and how much of them is code */
  load: { total: number; code: number };
  /** the same once a visitor has scrolled to its foot; absent where it was not measured */
  scrolled?: { total: number; code: number };
};
export const HOMES: readonly Home[] = [
  // React came as the first live piece was near, and the pictures as they were
  { name: "borgo", load: { total: 86, code: 7 }, scrolled: { total: 177, code: 80 } },
  { name: "SolidStart", load: { total: 310, code: 98 } },
  { name: "Astro", load: { total: 338, code: 9 } },
  { name: "Nuxt", load: { total: 1363, code: 827 } },
  { name: "Next.js", load: { total: 1623, code: 1104 } },
];
export const homeOf = (name: string): Home => HOMES.find((home) => home.name === name)!;

/** an empty page with one API call, 8 visitors at once: how many fewer pages a second 2.0 serves than 1.7, in percent */
export const EMPTY_PAGE_SLOWER = 3;

/** a server page with one small client component, in kB as they are sent (Brotli), 31 December 2026: docs/client-navigation.md, "use client" in a server page */
export const SENT = {
  // React and all that wakes one piece: "React only when a component is near"
  react: 66,
  // what borgo adds of its own: it finds the pieces and hands them to React
  finder: 6.4,
} as const;

/** the npm package, in MB */
export const PACKAGE = { before: 0.47, now: 2.2, parser: 6 } as const;
