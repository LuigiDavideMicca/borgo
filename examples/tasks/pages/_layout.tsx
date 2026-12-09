import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { apiFetch } from "borgo-framework";
import type { Me } from "@/.borgo/api-types";

export default function RootLayout({ children }: { children: ReactNode }) {
  // client-side session lookup: hydrating pages show "ciao <user> · logout",
  // zero-js pages keep the static login link and ship no extra script
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    // /api/session answers a visitor 200 with no user, where /api/me is a
    // 401: every page of a visitor would log an error that is none
    fetch("/api/session").then(async (res) => {
      setMe(res.ok ? ((await res.json()) as { user: Me | null }).user : null);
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
          borgo tasks
        </a>
        <nav>
          <a href="/">Home</a>
          <a href="/about">About</a>
          <a href="/slow">Streaming</a>
          <a href="/hydration">Hydration</a>
          <a href="/islands">Islands</a>
          <a href="/gallery">Gallery</a>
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
      <footer>demo app for the borgo framework</footer>
    </div>
  );
}
