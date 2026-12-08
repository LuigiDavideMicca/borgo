import { ThemeToggle } from "borgo-framework";

// The three themes, in the header of every page. Without javascript it is a
// form that posts the choice and comes back painted; as an island the same
// buttons repaint the page at once. Either way the choice is the
// borgo_theme cookie, which the server reads before it sends a byte.
export default function Toggle() {
  return <ThemeToggle className="theme" labels={{ system: "Auto" }} />;
}
