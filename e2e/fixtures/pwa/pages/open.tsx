import { openLink, redirect, type LoaderContext } from "borgo-framework";

export const loader = ({ request }: LoaderContext) => redirect(openLink(new URL(request.url).searchParams.get("link"), { allow: ["/notes/[id]"] }) ?? "/");

export default function Open() {
  return null;
}
