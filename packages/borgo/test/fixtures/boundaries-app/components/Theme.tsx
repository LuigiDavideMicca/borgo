"use client";
import { createContext, use, useState, type ReactNode } from "react";

const Theme = createContext("light");

export function ThemeProvider({ children }: { children?: ReactNode }) {
  const [theme, setTheme] = useState("dark");
  return (
    <Theme value={theme}>
      <button onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>theme</button>
      {children}
    </Theme>
  );
}

export function Themed() {
  return <i data-theme={use(Theme)}>{use(Theme)}</i>;
}
