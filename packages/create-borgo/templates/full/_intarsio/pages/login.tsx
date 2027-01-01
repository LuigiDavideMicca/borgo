import { ApiError, CsrfField, redirect, type ActionContext, type LoaderContext } from "borgo-framework";
import { FormError } from "@/lib/form-error";
import { pageHead } from "@/lib/head";

export const head = pageHead("Log in · {{name}}", "/login");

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
  const password = String(form.get("password") ?? "");
  try {
    await api("POST /api/login", { body: { username, password } });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 400)) {
      return { error: "wrong username or password", username };
    }
    throw error;
  }
  return redirect("/account");
}

export default function Login({ actionData }: { actionData?: { error?: string; username?: string } }) {
  return (
    <main>
      <h1>Log in</h1>
      <form method="post">
        <CsrfField />
        <input name="username" aria-label="Username" placeholder="Username" autoComplete="username" defaultValue={actionData?.username} />
        <input name="password" type="password" aria-label="Password" placeholder="Password" autoComplete="current-password" />
        <button type="submit">Log in</button>
      </form>
      <FormError of={actionData} />
      <p>
        No account? <a href="/register">Register</a>
      </p>
    </main>
  );
}
