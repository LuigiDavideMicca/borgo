import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { apiFetch } from "borgo-framework";
import { env } from "@/env";
import type { Me } from "@/.borgo/api-types";

export default function RootLayout({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    fetch("/api/me").then(async (res) => {
      setMe(res.ok ? await res.json() : null);
    });
    // asked again on every navigation, which is when children change: the
    // layout stays mounted from page to page, so asked once it went on
    // showing "login" to someone who had just signed in. Not a layout loader,
    // on purpose: a page served from a shared copy is rendered for nobody,
    // and who is looking is only known here
  }, [children]);

  // apiFetch, not fetch: a browser call to /api/* that changes something has
  // to echo the csrf token in a header, and this is what attaches it
  const logout = async () => {
    await apiFetch("/api/logout", { method: "POST" });
    location.assign("/");
  };

  return (
    <div className="app">
      <header>
        <a href="/" className="brand">
          <img src="/logo.svg" alt="" width={28} height={28} />
          {env.BORGO_PUBLIC_APP_NAME}
        </a>
        <nav>
          <a href="/">Notes</a>
          <a href="/news">News</a>
          <a href="/live">Live</a>
          <a href="/account">Account</a>
          {me ? (
            <span className="session">
              ciao <strong>{me.username}</strong> ·{" "}
              <button type="button" onClick={logout}>
                logout
              </button>
            </span>
          ) : (
            <a href="/login" className="session">
              login
            </a>
          )}
        </nav>
      </header>
      {children}
    </div>
  );
}
