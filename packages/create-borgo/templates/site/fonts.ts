import { defineFont } from "borgo-framework";

// One family, served by the site itself: no request to a font host, and a
// fallback face fitted to it so nothing moves when it arrives. Newsreader
// (OFL-1.1, fonts/newsreader/LICENSE.txt), the Latin subset, every weight
// from 200 to 800 in one variable file. `bunx borgo font add` downloads
// another one; https://github.com/LuigiDavideMicca/borgo/blob/main/docs/fonts.md
export const serif = defineFont({
  family: "Newsreader",
  src: [
    {
      path: "fonts/newsreader/newsreader-latin-wght-normal.woff2",
      weight: "200 800",
      unicodeRange: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
      preload: true,
    },
  ],
  fallback: ["serif"],
  // the custom property style.scss sets the body in, and Tailwind's font-serif
  variable: "--font-serif",
});
