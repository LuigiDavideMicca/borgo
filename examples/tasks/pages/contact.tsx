import { ApiError, CsrfField, redirect, type ActionContext, type LoaderContext } from "borgo-framework";
import { pageHead } from "@/lib/head";

export const head = pageHead("Contact · borgo tasks", "/contact");

type Values = { name: string; email: string; message: string };
type Sent = { fields?: Record<string, string>; error?: string; values?: Values };

// a new id for every form shown: the same form sent twice is one letter
export async function loader({ request }: LoaderContext) {
  return { submission: crypto.randomUUID(), sent: new URL(request.url).searchParams.get("sent") === "1" };
}

export async function action({ request, api }: ActionContext): Promise<Sent | Response> {
  const form = await request.formData();
  const field = (name: string) => String(form.get(name) ?? "");
  const values = { name: field("name"), email: field("email"), message: field("message") };
  try {
    // the trap goes along as it came: the api is what tells a bot from a person
    await api("POST /api/contact", { body: { ...values, website: field("website"), submission: field("submission") } });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 422) return { fields: error.fields(), values };
    if (error.status === 413) return { error: "The message is too long to send.", values };
    if (error.status === 429) return { error: "Too many messages from your address: try again in an hour.", values };
    if (error.status === 503) return { error: "The contact form is not set up on this server.", values };
    return { error: "The message was not sent: try again in a moment.", values };
  }
  return redirect("/contact?sent=1");
}

export default function Contact({ submission, sent, actionData }: { submission: string; sent: boolean; actionData?: Sent }) {
  if (sent) {
    return (
      <main>
        <h1>Contact</h1>
        <p data-testid="contact-sent">Thank you: your message is on its way.</p>
        <p>
          <a href="/contact">Write another</a>
        </p>
      </main>
    );
  }
  const fields = actionData?.fields ?? {};
  const values = actionData?.values;
  return (
    <main>
      <h1>Contact</h1>
      <form method="post">
        <CsrfField />
        <input type="hidden" name="submission" value={submission} />
        <label>
          Name
          <input name="name" defaultValue={values?.name} autoComplete="name" required maxLength={100} />
        </label>
        {fields.name && <p className="error">{fields.name}</p>}
        <label>
          Email
          <input name="email" type="email" defaultValue={values?.email} autoComplete="email" required />
        </label>
        {fields.email && <p className="error">{fields.email}</p>}
        <label>
          Message
          <textarea name="message" defaultValue={values?.message} required maxLength={5000} rows={6} />
        </label>
        {fields.message && <p className="error">{fields.message}</p>}
        <div className="contact-trap" aria-hidden="true">
          <label>
            Leave this empty
            <input name="website" tabIndex={-1} autoComplete="off" />
          </label>
        </div>
        <button>Send</button>
      </form>
      {(actionData?.error ?? fields.submission) && (
        <p className="error" data-testid="contact-error">
          {actionData?.error ?? fields.submission}
        </p>
      )}
      <p>What you write is sent to us by mail. The server keeps it until it has been sent, and for a week if it could not be.</p>
    </main>
  );
}
