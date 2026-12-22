import { ThemeToggle, useTheme } from "borgo-framework";

export default function Toggle() {
  const { theme, resolved, axes, setTheme } = useTheme();
  return (
    <div>
      <ThemeToggle />
      <button id="default" onClick={() => setTheme(null)}>
        Default
      </button>
      <button id="compact" onClick={() => setTheme({ density: "compact" })}>
        Compact
      </button>
      <output>{`${theme} ${resolved ?? "?"} ${axes.density}`}</output>
    </div>
  );
}
