import type { ReactNode } from "react";
import { Frame } from "@/lib/frame";

// names no <Island> itself: the island is inside Frame
export default function FramedLayout({ children }: { children: ReactNode }) {
  return <Frame>{children}</Frame>;
}
