import { Island, type LayoutProps, type LoaderContext } from "borgo-framework";
import { SITE } from "@/lib/content";

// the card of every page that draws none of its own: see lib/card.tsx
export { layoutCard as card } from "@/lib/card";

// the frame of every page: where the reader is, for the menu, and the
// site's address, for the canonical link every head writes (lib/head.ts)
export async function loader({ request }: LoaderContext) {
  return { here: new URL(request.url).pathname, origin: process.env.BORGO_ORIGIN ?? "" };
}

const LINKS = [
  { href: "/", label: "Home" },
  { href: "/blog", label: "Blog" },
  { href: "/about", label: "About" },
];

export default function Frame({ children, here }: LayoutProps<typeof loader>) {
  const current = (href: string) => (href === "/" ? here === "/" : here === href || here.startsWith(`${href}/`));
  return (
    <>
      <header className="masthead">
        <a className="brand" href="/">
          <img src="/logo.svg" alt="" width={28} height={28} />
          {SITE.name}
        </a>
        <nav aria-label="Site">
          {LINKS.map((link) => (
            <a key={link.href} href={link.href} aria-current={current(link.href) ? "page" : undefined}>
              {link.label}
            </a>
          ))}
        </nav>
        <Island name="ThemeToggle" />
      </header>
      {children}
      <footer className="colophon">
        <p>
          {SITE.name} · <a href="/feed.xml">Feed</a> · built with <a href="https://borgo.luigimicca.com">borgo</a>
        </p>
      </footer>
    </>
  );
}
