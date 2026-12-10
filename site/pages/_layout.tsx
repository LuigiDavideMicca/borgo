import type { LayoutProps, LoaderContext } from "borgo-framework";
import { Footer, Nav } from "@/components/Chrome";
import { version } from "@/lib/releases";

// the card of every page that draws none of its own: see lib/card.tsx
export { layoutCard as card } from "@/lib/card";

// client/site.ts, on every page: the copy buttons, the menu, the sections
// that arrive as they are scrolled to, and the docs' table of contents
export const scripts = ["site"];

// the frame of every page: which version this is, and where the reader is
export async function loader({ request }: LoaderContext) {
  return { version: version(), here: new URL(request.url).pathname };
}

export default function Frame({ children, version, here }: LayoutProps<typeof loader>) {
  return (
    <>
      <Nav version={version} here={here} />
      <div id="content">{children}</div>
      <Footer version={version} />
    </>
  );
}
