import { CsrfField, useApi, type ActionContext, type Head, type HeadContext, type LoaderContext } from "borgo-framework";
import { pageHead } from "@/lib/head";

export const hydrate = false;

// what the page needs from its address: [name] in the name of this file
export const loader = ({ params }: LoaderContext) => ({ name: params.name });

type Props = { name: string; actionData?: { greeting?: string } };

export const head = ({ name }: Props, context: HeadContext): Head =>
  pageHead(`Hello, ${name} · {{name}}`, `/hello/${encodeURIComponent(name)}`)(null, context);

// a server component: it asks the Go API for what it draws, where it draws
// it. The route and the shape of the answer come from the Go code
async function Greeting({ name }: { name: string }) {
  const api = useApi();
  const { message } = await api("GET /api/hello/{name}", { params: { name } });
  return <h1>{message}</h1>;
}

// a form post, handled on the server; the body of the api call is typed too
export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  const name = String(form.get("name") ?? "").trim() || "stranger";
  const { message } = await api("POST /api/hello", { body: { name } });
  return { greeting: message };
}

export default function Hello({ name, actionData }: Props) {
  return (
    <main>
      <Greeting name={name} />
      <p>The line above was asked of the Go API by a component, on the server.</p>
      <form method="post" id="greet">
        <CsrfField />
        <p role="status">{actionData?.greeting ?? "Posts to a server action, typed body end to end."}</p>
        <input name="name" aria-label="Your name" placeholder="Your name" />
        <button type="submit">Greet</button>
      </form>
      <a href="/">← Back home</a>
    </main>
  );
}
