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

/** what a home page transfers until it has loaded, and how much of it is code, in kB: one run each, 1440 x 900, an empty cache */
export const HOMES_DAY = "30 December 2026";
export const HOMES: ReadonlyArray<readonly [name: string, total: number, code: number]> = [
  ["borgo", 86, 7],
  ["SolidStart", 310, 98],
  ["Astro", 338, 9],
  ["Nuxt", 1363, 827],
  ["Next.js", 1623, 1104],
];

/** the same home of ours once a visitor has scrolled to its foot: React came as the first live piece was near, and the pictures as they were */
export const HOME_SCROLLED = { total: 177, code: 80 } as const;

/** an empty page with one API call, 8 visitors at once: how many fewer pages a second 2.0 serves than 1.7, in percent */
export const EMPTY_PAGE_SLOWER = 3;

/** a server page with one client component, in kB gzipped: docs/client-navigation.md, "use client" in a server page */
export const SENT = {
  // React and all that wakes one piece: "React only when a component is near"
  react: 66,
  // what borgo adds of its own: it finds the pieces and hands them to React
  finder: 7.1,
} as const;

/** the npm package, in MB */
export const PACKAGE = { before: 0.47, now: 2.2, parser: 6 } as const;
