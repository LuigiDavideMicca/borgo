import { useSite } from "borgo-framework";
import type { ReactNode } from "react";
import type { SiteData } from "@/sites";

export default function Frame({ children }: { children: ReactNode }) {
  const site = useSite<SiteData>();
  return (
    <div id="frame" data-site={site.id} style={{ borderTop: `4px solid ${site.data.color}` }}>
      <p id="brand">{site.data.brand}</p>
      {children}
    </div>
  );
}
