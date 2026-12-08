import { defineHosts, defineRedirects } from "borgo-framework";

// the addresses this app used to have, answered by the go front before any
// render; e2e/redirects.e2e.ts holds what a browser makes of them
const englishOnly = ["install"];

export const redirects = defineRedirects([
  // a route renamed: /todo/7 is /tasks/7 now, and the list is the home page
  { from: "/todo", to: "/", status: 308 },
  { from: "/todo/[id]", to: "/tasks/[id]", status: 301 },
  // a section moved, every address under it
  { from: "/handbook/[...slug]", to: "/en/guide/[...slug]", status: 308 },
  // a list computed when the build runs: old addresses under /it/manuale sent
  // to the english guide. pages/[lang]/[...rest].tsx answers them too, hence override
  ...englishOnly.map((slug) => ({ from: `/it/manuale/${slug}`, to: `/en/guide/${slug}`, status: 307 as const, override: true })),
]);

// the names the app used to be reached at: a request for one of them is sent
// to the same path on the name it has now, by the front, before anything
// else reads it. e2e/redirects.e2e.ts asks for them with a Host header
export const hosts = defineHosts({
  redirects: [
    { from: "www.tasks.example", to: "https://tasks.example", status: 308 },
    { from: "*.tasks-old.example", to: "https://tasks.example", status: 301 },
  ],
});
