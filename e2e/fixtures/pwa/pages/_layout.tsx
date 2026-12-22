import { useEffect, useState, type ReactNode } from "react";
import { registerServiceWorker, setTheme, useInstall, useLaunch } from "borgo-framework";

export default function Layout({ children }: { children: ReactNode }) {
  const [kept, setKept] = useState(0);
  const { way, install } = useInstall();
  useLaunch((url) => (url.searchParams.get("go") === "stay" ? null : undefined));
  useEffect(() => registerServiceWorker(), []);
  return (
    <>
      <div className="titlebar" />
      <header>
        <button id="keep" onClick={() => setKept(kept + 1)}>
          {kept}
        </button>
        <span id="way">{way}</span>
        {way === "prompt" && (
          <button id="install" onClick={install}>
            Install
          </button>
        )}
        <button id="dark" onClick={() => setTheme("dark")}>
          Dark
        </button>
      </header>
      {children}
    </>
  );
}
