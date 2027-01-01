import { CsrfField, redirect, useApi, type ActionContext } from "borgo-framework";
import { pageHead } from "@/lib/head";

export const head = pageHead("Account · {{name}}", "/account");
export const hydrate = false;

// logout as a form action, for the button below and the one in the header
export async function action({ api }: ActionContext) {
  await api("POST /api/logout");
  return redirect("/");
}

// the guard is middleware.ts: an unauthenticated visit is redirected to
// /login before anything here is drawn
async function SignedInAs() {
  const api = useApi();
  const me = await api("GET /api/me");
  return (
    <p>
      Signed in as <strong>{me.username}</strong>.
    </p>
  );
}

export default function Account() {
  return (
    <main>
      <h1>Account</h1>
      <SignedInAs />
      <form method="post">
        <CsrfField />
        <button type="submit">Log out</button>
      </form>
    </main>
  );
}
