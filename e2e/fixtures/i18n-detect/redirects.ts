import { defineRedirects } from "borgo-framework";

// the addresses Next gave the social cards, which LinkedIn and Bluesky keep:
// each is sent to the card borgo draws, without the hash Next put in the query
export const redirects = defineRedirects([
  { from: "/opengraph-image", to: "/og/en.png", status: 301, keepQuery: false },
  { from: "/[lang]/opengraph-image", to: "/og/[lang].png", status: 301, keepQuery: false, override: true },
  { from: "/[lang]/[section]/[slug]/opengraph-image", to: "/og/[lang]/[section]/[slug].png", status: 301, keepQuery: false, override: true },
]);
