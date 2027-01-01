import { useTheme } from "borgo-framework";

const CHOICES = [["light", "Light"], ["dark", "Dark"], ["system", "System"]] as const;

// The three themes, in the header of every page. It is a form: it posts the
// choice to /_theme, borgo's own address, and the page comes back painted. In a
// browser with JavaScript client/site.ts takes the click and repaints at once,
// with borgo's setTheme and without React. Either way the choice is the
// borgo_theme cookie, which the server reads before it sends a byte.
export function ThemeToggle() {
  const { theme } = useTheme();
  return (
    <form method="post" action="/_theme" className="theme" aria-label="Colours" data-live-piece="">
      {CHOICES.map(([value, name]) => (
        <button key={value} type="submit" name="theme" value={value} aria-pressed={theme === value}>
          {name}
        </button>
      ))}
    </form>
  );
}
