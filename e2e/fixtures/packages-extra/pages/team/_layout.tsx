import type { LayoutProps, LoaderContext } from "borgo-framework";

// the app's guard, in front of every page under /team - the pages a package
// mounts there in a layout of its own included: the guard runs, and neither
// this frame nor the root's is drawn around them
export const guard = ({ request }: LoaderContext) =>
  new URL(request.url).searchParams.has("deny") ? new Response("denied by the app's guard", { status: 403 }) : undefined;

export default function Team({ children }: LayoutProps) {
  return <div id="team-frame">{children}</div>;
}
