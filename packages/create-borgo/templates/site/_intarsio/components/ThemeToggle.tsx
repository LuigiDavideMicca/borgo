"use client";

import { ThemeToggle as Buttons } from "borgo-framework";

// The three themes, in the header of every page. Without javascript it is a
// form that posts the choice and comes back painted; with it the same buttons
// repaint the page at once. Either way the choice is the borgo_theme cookie,
// which the server reads before it sends a byte.
export function ThemeToggle() {
  return <Buttons className="theme" labels={{ system: "Auto" }} />;
}
