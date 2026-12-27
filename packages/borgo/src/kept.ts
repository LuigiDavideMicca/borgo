// <Kept>: for a server page with "use client" boundaries (BORGO_ENGINE=2). Children a server component passes to
// a client component cross as React elements the component can read - count, map, clone, a child's type and
// props - and for that the browser is told what the markup does not say and makes elements of the nodes. Wrapped
// in this they are KEPT instead: the server's markup, which the browser places where the component draws it and
// never reads. Nothing is written of them beside the markup and nothing is built, whatever they hold.
//
//   <Shell><Kept><Rows /></Kept></Shell>        five thousand rows the shell only passes on
//
// What the component is handed in their place is one thing that stands for the markup: one child to
// Children.count, nothing to clone or look into. They are sent whether or not the component draws them
// (<OnlyIfDrawn> is the one that changes that), and drawn, hidden and drawn again they are whole.
//
// It is a server component's to use, and no code of it reaches a browser. Anywhere else - a hydrated page, inside
// a client component, away from a client component's props - it draws its children and nothing more. A module of
// its own: the server knows it by identity, and nothing else of borgo comes with it.
import type { ReactNode } from "react";

export function Kept({ children }: { children?: ReactNode }): ReactNode {
  return children;
}
