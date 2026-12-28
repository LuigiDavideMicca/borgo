import { useTenant } from "borgo-framework";
import type { ReactNode } from "react";

export default function Frame({ children }: { children: ReactNode }) {
  const tenant = useTenant();
  return (
    <div id="frame" data-tenant={tenant.id} style={{ color: "var(--brand)" }}>
      <p id="brand">{tenant.data.name}</p>
      {children}
    </div>
  );
}
