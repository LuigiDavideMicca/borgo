import { defineTheme } from "borgo-framework";

// Light, dark, or what the visitor's system says: chosen with the toggle in
// the header (islands/ThemeToggle.tsx), kept in the borgo_theme cookie and
// read on the server, so a page leaves already painted in it. style.scss
// draws the two palettes from data-theme, and public/phase.js gives the
// village the sky that goes with it.
export const theme = defineTheme({ default: "system" });
