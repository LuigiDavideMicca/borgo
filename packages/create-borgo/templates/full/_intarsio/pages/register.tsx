import { ApiError, CsrfField, redirect, type ActionContext, type LoaderContext } from "borgo-framework";
import { FormError } from "@/lib/form-error";
import { pageHead } from "@/lib/head";

export const head = pageHead("Register · {{name}}", "/register");

export const hydrate = false;

// a loader and not a component: it decides before the first byte is sent
export async function loader({ api }: LoaderContext) {
  try {
    await api("GET /api/me");
    return redirect("/account");
  } catch {
    return {};
  }
}

export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  const username = String(form.get("username") ?? "").trim();
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!username || !password) return { error: "username and password required", username, email };
  // the api refuses an empty username or password; the rest of the form is
  // this app's to validate, here, where the message can be shown
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return { error: "a valid email is required", username, email };
  try {
    await api("POST /api/register", { body: { username, password, email } });
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return { error: "username taken", username, email };
    throw error;
  }
  return redirect("/account");
}

export default function Register({ actionData }: { actionData?: { error?: string; username?: string; email?: string } }) {
  return (
    <main>
      <h1>Register</h1>
      <form method="post">
        <CsrfField />
        <input name="username" aria-label="Username" placeholder="Username" autoComplete="username" defaultValue={actionData?.username} />
        <input name="email" type="email" aria-label="Email" placeholder="Email" autoComplete="email" defaultValue={actionData?.email} />
        <input name="password" type="password" aria-label="Password" placeholder="Password" autoComplete="new-password" />
        <button type="submit">Create account</button>
      </form>
      <FormError of={actionData} />
      <p>
        Already registered? <a href="/login">Log in</a>
      </p>
    </main>
  );
}
