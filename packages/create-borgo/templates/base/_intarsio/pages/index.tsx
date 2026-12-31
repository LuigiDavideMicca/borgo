import { CallGo } from "@/components/CallGo";
import { env } from "@/env";
import { pageHead } from "@/lib/head";

export const head = pageHead("{{name}}", "/", "react pages server-rendered by bun, api routes in go");

// a server page: its components run on the server, and the browser gets their
// HTML. The one piece that has to answer a click is components/CallGo.tsx.
// It is the same for every visitor and asks the api nothing while it is
// drawn, so `bun run export` writes it to dist/site as it is
export const hydrate = false;

export default function Home() {
  return (
    <main className="hero">
      <img src="/logo.svg" alt="borgo" width={120} height={120} />
      <h1>borgo</h1>
      <p className="tagline">React pages server-rendered by Bun · API routes written in Go</p>
      <p className="hint">
        Get started by editing <code>pages/index.tsx</code>
      </p>

      <div className="cards">
        <a className="card" href="/hello/world">
          <h2>Server component →</h2>
          <p>A component asks the Go API for what it draws, on the server. None of its code is sent.</p>
        </a>
        <a className="card" href="/hello/world#greet">
          <h2>Form action →</h2>
          <p>A classic form post handled by a server action, typed body end to end.</p>
        </a>
        <a className="card" href="/about">
          <h2>One live piece →</h2>
          <p>
            A page of finished HTML, with one <code>"use client"</code> component set into it.
          </p>
        </a>
        <a className="card" href="/live">
          <h2>Realtime →</h2>
          <p>Server-sent events from a Go goroutine, streamed through the front server.</p>
        </a>
        <a className="card" href="/now">
          <h2>Cached page →</h2>
          <p>
            <code>revalidate = 60</code>: rendered once, shared with every visitor for a minute,
            then re-rendered.
          </p>
        </a>
        <CallGo />
        <a className="card" href="https://github.com/LuigiDavideMicca/borgo">
          <h2>Docs →</h2>
          <p>Conventions, the roadmap and the whole framework source, small enough to read.</p>
        </a>
      </div>

      <p className="credit">
        {env.BORGO_PUBLIC_APP_NAME} · built with{" "}
        <a href="https://github.com/LuigiDavideMicca/borgo">borgo</a> · a framework by{" "}
        <a href="https://luigimicca.com">Luigi Micca</a>
      </p>
    </main>
  );
}
