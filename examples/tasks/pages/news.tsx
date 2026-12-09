import type { Head, LoaderContext } from "borgo-framework";
import { pageHead } from "@/lib/head";

export const head = ({ language }: { language: string }): Head =>
  pageHead(language === "it" ? "Notizie · borgo" : "News · borgo", "/news", {
    lang: language,
    meta: [{ name: "description", content: "isr demo page for the borgo framework" }],
  });

// isr: rendered once as nobody, cached, served to everyone for a minute — or
// until the api calls borgo.RevalidateTag("news"). the render stamp is how a
// human (and the e2e) can tell a cached copy: two requests inside the window
// carry the same stamp.
export const revalidate = 60;
export const tags = ["news"];
// in two languages: one shared copy for each. A visitor gets the one their
// browser asks for, English when it asks for neither, and the copy is
// rendered with Accept-Language set to that one tag and nothing else
export const languages = ["en", "it"];

export async function loader({ api, request }: LoaderContext) {
  const { tasks } = await api("GET /api/tasks");
  // in production this is "en" or "it", whichever way the page is
  // answered; under `borgo dev`, which has no front in between, it is
  // whatever the browser sent
  const asked = (request.headers.get("accept-language") ?? "").toLowerCase();
  const language = asked.startsWith("it") ? "it" : "en";
  return { count: (tasks ?? []).length, renderedAt: new Date().toISOString(), language };
}

export default function News({ count, renderedAt, language }: { count: number; renderedAt: string; language: string }) {
  return (
    <main>
      <h1 data-testid="newsroom">{language === "it" ? "Redazione" : "Newsroom"}</h1>
      <p>
        There {count === 1 ? "is" : "are"} <strong data-testid="count">{count}</strong> task
        {count === 1 ? "" : "s"} in the system — as of the last render.
      </p>
      <p>
        This page declares <code>revalidate = 60</code> with <code>tags = ["news"]</code>: the copy
        you are reading was rendered at <time data-testid="rendered-at">{renderedAt}</time> and is
        shared with every visitor until it goes stale or the api drops it.
      </p>
    </main>
  );
}
