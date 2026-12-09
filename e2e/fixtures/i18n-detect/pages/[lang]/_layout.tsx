import type { ReactNode } from "react";
import { LanguageSwitcher } from "../../components/LanguageSwitcher";

export default function Frame({ children }: { children: ReactNode }) {
  return (
    <div>
      <LanguageSwitcher />
      {children}
    </div>
  );
}
