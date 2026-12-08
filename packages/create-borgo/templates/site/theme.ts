import { defineTheme } from "borgo-framework";

// Light, dark, or what the visitor's system says: chosen with the toggle in
// the header, kept in the borgo_theme cookie, and read on the server, so a
// page leaves already painted in it - no script in the head, no flash, with
// javascript off too. style.scss draws both with light-dark().
export const theme = defineTheme({ default: "system" });
