import type { LayoutProps } from "borgo-framework";

// the package's own frame: the only one around its pages
export default function NotesFrame({ children }: LayoutProps) {
  return <section id="notes-frame">{children}</section>;
}
