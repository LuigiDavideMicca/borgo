import { defineFont } from "borgo-framework";

// Funnel Display and Funnel Sans, 6.0.1, from Fontsource (@fontsource-variable/funnel-display,
// @fontsource-variable/funnel-sans), OFL-1.1: LICENSE.txt beside the files of each.
const LATIN = "U+0020-007E,U+00A0-00AC,U+00AE-00B4,U+00B6-00FF,U+0131,U+0152-0153,U+02C6,U+02DA,U+02DC,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+2044,U+20AC,U+2122,U+2212";

// titles, and whatever is short: the one file asked for before the stylesheet is read
export const display = defineFont({
  family: "Funnel Display",
  variable: "--font-display",
  src: [{ path: "fonts/funnel-display/funnel-display-latin-wght-normal.woff2", weight: "300 800", unicodeRange: LATIN, preload: true }],
  // a social card cannot read a variable font at a weight of its choosing
  card: [
    { path: "fonts/funnel-display/funnel-display-latin-400-normal.woff2", weight: 400 },
    { path: "fonts/funnel-display/funnel-display-latin-600-normal.woff2", weight: 600 },
  ],
  fallback: ["system-ui", "sans-serif"],
});

// what is read for longer than a line
export const sans = defineFont({
  family: "Funnel Sans",
  variable: "--font-sans",
  src: [{ path: "fonts/funnel-sans/funnel-sans-latin-wght-normal.woff2", weight: "300 800", unicodeRange: LATIN }],
  fallback: ["system-ui", "sans-serif"],
});
