import { useState } from "react";

// the layout's alone: no page's file holds it
export default function Nav() {
  const [seen] = useState(() => "NAV-STATE");
  return (
    <nav data-seen={seen}>
      NAV-0 <a href="/">home</a> <a href="/other">other</a> <a href="/notes">notes</a>
    </nav>
  );
}
