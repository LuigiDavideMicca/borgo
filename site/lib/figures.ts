// Every measured figure of the pages that are written by hand, in this one
// file: measure again, change it here, and the home, "New in 2.0" and
// "Intarsio" say the new one. The figures of /benchmarks are not here: they are
// read from bench/results (lib/bench.ts).

/** one page of the benchmark app, drawn by react-dom/server and by Intarsio: docs/performance.md, "The page renderer" */
export const ENGINE = {
  day: "31 December 2026",
  connections: 64,
  rounds: 15,
  // pages a second, and what the median visitor waits, in milliseconds; the
  // lowest and the highest round beside each
  pages: { react: 5945, intarsio: 8008, reactRange: [5864, 6051], intarsioRange: [7870, 8255] },
  wait: { react: 10.3, intarsio: 7.8, reactRange: [10.1, 10.5], intarsioRange: [7.4, 7.9] },
  // the slowest visitor in a hundred, milliseconds
  p99: { react: 15.8, intarsio: 11.6 },
  // at half the load, what the median visitor waits
  halfLoad: { react: 2.3, intarsio: 2.4 },
  machine: "an i7-1165G7 laptop with 32 GB, Windows 11, Bun 1.5.0, React 19.3.1",
} as const;

/** the sites a home page is compared with: the median of five visits each, 1440 x 900, an empty cache, on the day below */
export const HOMES_DAY = "31 December 2026";
export type Home = {
  name: string;
  /** kB transferred until a second after the page has loaded, and how much of them is code */
  load: { total: number; code: number };
  /** the same once a visitor has scrolled to its foot */
  scrolled: { total: number; code: number };
};
export const HOMES: readonly Home[] = [
  { name: "borgo", load: { total: 86, code: 4 }, scrolled: { total: 178, code: 78 } },
  { name: "SolidStart", load: { total: 310, code: 98 }, scrolled: { total: 310, code: 98 } },
  { name: "Astro", load: { total: 338, code: 9 }, scrolled: { total: 526, code: 9 } },
  { name: "Nuxt", load: { total: 1331, code: 827 }, scrolled: { total: 2024, code: 908 } },
  { name: "Next.js", load: { total: 1475, code: 1042 }, scrolled: { total: 1723, code: 1150 } },
];
export const homeOf = (name: string): Home => HOMES.find((home) => home.name === name)!;

/** how many fewer pages a second 2.0 serves than 1.7 with react-dom/server, in percent: a normal page, and one with an API call and almost nothing else */
export const SLOWER_WITH_REACT = { page: 4, empty: 13 } as const;
/** the same almost empty page, drawn by Intarsio */
export const EMPTY_SLOWER_WITH_INTARSIO = 3;
/** how many more normal pages a second than 1.7, drawn by Intarsio, in percent */
export const FASTER_WITH_INTARSIO = 29;

/** a server page with one small client component, in kB as they are sent (Brotli), 31 December 2026: docs/client-navigation.md, "use client" in a server page */
export const SENT = {
  // React and all that wakes one piece: "React only when a component is near"
  react: 66,
  // what borgo adds of its own: it finds the pieces and hands them to React
  finder: 6.4,
} as const;

/** the npm package, in MB */
export const PACKAGE = { before: 0.47, now: 2.2, parser: 6 } as const;
