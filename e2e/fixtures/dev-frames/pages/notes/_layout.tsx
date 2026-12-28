import type { ReactNode } from "react";

export default function NotesLayout({ children }: { children: ReactNode }) {
  return <section data-notes="NOTES-0">{children}</section>;
}
