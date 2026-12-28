// <OnlyIfDrawn>: for a server page with "use client" boundaries (BORGO_ENGINE=2). Children a server component
// passes to a client component are rendered and sent whether or not that component draws them - they are in the
// document, hidden, for the moment it shows them. Wrapped in this - as the prop itself or anywhere among the children - they are rendered and
// sent only where the client component draws them while the server renders it, and are otherwise not rendered at
// all: nothing of them runs and nothing of them is in the document.
//
//   <Paywall subscribed={user.paid}><OnlyIfDrawn><Article id={id} /></OnlyIfDrawn></Paywall>
//
// It is a server component's to use, and no code of it reaches a browser. Anywhere else - a hydrated page, inside
// a client component - it draws its children and nothing more. A module of its own: the server knows it by
// identity, and nothing else of borgo comes with it.
import type { ReactNode } from "react";

export function OnlyIfDrawn({ children }: { children?: ReactNode }): ReactNode {
  return children;
}
