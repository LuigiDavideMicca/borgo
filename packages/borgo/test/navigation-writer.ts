// The writer of a navigation as the tests ask it for an answer (src/navigation-writer.ts): the lines, and what the
// reference reader makes of them.
import * as React from "react";
import { boundaryLayers, referenceTable } from "../src/boundaries";
import { navigationAnswer, pageComponents, type NavigationOptions, type NavigationPage, type PageComponents } from "../src/navigation-writer";
import { decode, type Tab } from "./navigation-format";
import { engine } from "./ssr-string/engine";

export const PAGE: NavigationPage = { build: "b", route: "pages/p.tsx", tpl: "t-0.json", file: new Set() };
// (a page's table is one for the life of a server)
const tables = new Map<unknown[], PageComponents>();
export type Got = { text: string; pieces: string[]; facts: { csrf: boolean }; errors: unknown[] };
export async function answerOf(element: unknown, page: Partial<NavigationPage> & { values?: unknown[] } = {}, options: NavigationOptions = {}): Promise<Got> {
  const errors: unknown[] = [];
  const { values, ...more } = page;
  if (values && !tables.has(values)) tables.set(values, pageComponents(values, "boundary.js"));
  const components = values && tables.get(values);
  const { lines, facts } = navigationAnswer(engine, React as never, element, { ...PAGE, components, ...more }, { onError: (error) => (errors.push(error), "d"), ...options });
  const pieces: string[] = [];
  for await (const piece of lines) pieces.push(piece);
  return { text: pieces.join(""), pieces, facts, errors };
}
// the components of a page, by the number an answer calls them
export const byNumber = (values: unknown[]) => pageComponents(values, "boundary.js").code.map(([, , name]) => name.split(".").reduce((o: any, key) => o[key], values));
// the document of a page with client components, as the server draws it (server.ts)
export const layersOf = (values: unknown[]) => ({ plain: true, ...boundaryLayers(referenceTable(values), [], {}, { React: React as never }) });
export const TAB: Tab = { build: "b", file: "t-0.json", templates: {} };
export const read = (text: string, tab: Partial<Tab> = {}) => decode(new TextEncoder().encode(text), { ...TAB, ...tab });
