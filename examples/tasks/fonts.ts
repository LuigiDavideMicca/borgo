import { defineFont } from "borgo-framework";

// Inter, latin subset, from the @fontsource/inter package (SIL Open Font License, fonts/OFL.txt)
export const sans = defineFont({
  family: "Inter",
  variable: "--font-sans",
  src: [
    { path: "fonts/inter-latin-400-normal.woff2", weight: 400, preload: true },
    { path: "fonts/inter-latin-700-normal.woff2", weight: 700 },
  ],
  fallback: ["system-ui", "sans-serif"],
});
