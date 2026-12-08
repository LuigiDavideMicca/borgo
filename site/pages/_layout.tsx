import type { LayoutProps, LoaderContext } from "borgo-framework";
import { Footer, Nav } from "@/components/Chrome";

// the card of every page that draws none of its own: see lib/card.tsx
export { layoutCard as card } from "@/lib/card";

// the frame of every page: which version this is, and where the reader is
export async function loader({ request }: LoaderContext) {
  const { version } = await import("@/content.gen");
  return { version, here: new URL(request.url).pathname };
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
