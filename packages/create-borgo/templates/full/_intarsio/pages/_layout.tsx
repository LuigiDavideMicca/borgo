import type { ReactNode } from "react";
import { Session } from "@/components/session";
import { env } from "@/env";

export default function RootLayout({ children }: { children: ReactNode }) {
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
          <Session />
        </nav>
      </header>
      {children}
    </div>
  );
}
