import { useApi } from "borgo-framework";

export const head = {
  title: "{{name}}",
  meta: [{ name: "description", content: "react pages server-rendered by bun, api routes in go" }],
};

// a server page: its components run on the server, and the browser gets their
// HTML and none of their code. One that has to answer a click goes in a file
// of its own that begins with "use client"
export const hydrate = false;

// the api may be asked once at export time, which is what lets
// `bun run export` write this page instead of skipping it
export const prerender = true;

async function Greeting() {
  const api = useApi();
  const { message } = await api("GET /api/hello");
  return <p className="tagline">{message}</p>;
}

export default function Home() {
  return (
    <main className="hero">
      <img src="/logo.svg" alt="borgo" width={120} height={120} />
      <h1>borgo</h1>
      <Greeting />
      <p className="hint">
        Get started by editing <code>pages/index.tsx</code> and <code>api/hello.go</code>
      </p>
    </main>
  );
}
