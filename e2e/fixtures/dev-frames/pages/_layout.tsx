import { useEffect, useState, type ReactNode } from "react";
import { apiFetch } from "borgo-framework";
import Nav from "../components/Nav";
import Badge from "../components/Badge";
import { opened } from "../lib/opened";

export const loader = async () => ({ served: "LOADED-0" });

export default function Layout({ children, served }: { children: ReactNode; served?: string }) {
  const [open, setOpen] = useState(0);
  useEffect(() => {
    document.documentElement.dataset.layout = typeof apiFetch;
    document.documentElement.dataset.module = opened();
  });
  return (
    <div>
      <Nav />
      <button data-testid="open" onClick={() => setOpen((n) => n + 1)}>
        opened {open}
      </button>
      <p data-testid="served">{served}</p>
      <Badge where="layout" />
      {children}
      <footer>FOOTER-0</footer>
    </div>
  );
}
