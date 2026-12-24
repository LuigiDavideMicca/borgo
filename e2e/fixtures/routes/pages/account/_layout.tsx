import { redirect, type Guard, type LayoutProps } from "borgo-framework";

declare module "borgo-framework" {
  interface GuardData {
    user?: string;
  }
}

// the guard of everything under /account: a visitor without the cookie is sent to /login
export const guard: Guard = ({ request }) => {
  const user = /(?:^|;\s*)user=([a-z]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
  if (!user) return redirect(`/login?next=${encodeURIComponent(new URL(request.url).pathname)}`);
  return { user };
};

export default function Account({ children }: LayoutProps) {
  return <section data-frame="account">{children}</section>;
}
