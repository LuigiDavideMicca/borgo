import type { LayoutProps, LoaderContext } from "borgo-framework";

// the app's guard: it stands in front of every page under this layout, the
// pages a package mounts included
export const guard = ({ request }: LoaderContext) =>
  new URL(request.url).searchParams.has("deny") ? new Response("denied by the app's guard", { status: 403 }) : undefined;

export default function Root({ children }: LayoutProps) {
  return (
    <div id="app-frame">
      <nav>
        <a id="to-home" href="/">Home</a> <a id="to-views" href="/analytics">Views</a>
      </nav>
      {children}
    </div>
  );
}
