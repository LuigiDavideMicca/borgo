import { content } from "borgo-framework";
import { REPO } from "@/lib/site";

export type Release = { version: string; date: string; url: string; html: string };

// The changelog is one file, which the build renders whole (content.ts).
// A release is the stretch from one of its `##` headings to the next:
// "[1.4.0](the diff) (2026-12-09)". The headings inside a release lose the
// ids and anchors the build gave them: fifteen releases each have a
// "Features", and the address of a release is #v1.4.0, which the page writes.
let cut: Release[] | undefined;

export function releases(): Release[] {
  if (cut) return cut;
  const entry = content.getEntry("changelog", "CHANGELOG");
  if (!entry) throw new Error("the changelog collection has no CHANGELOG.md");
  const heading = /<h2 id="[^"]*">([\s\S]*?)<a class="anchor"[^>]*>#<\/a><\/h2>/g;
  const marks = [...entry.html.matchAll(heading)];
  const out: Release[] = [];
  marks.forEach((mark, i) => {
    const said = mark[1]!.replace(/<[^>]+>/g, "");
    const version = said.match(/^\s*(\d+\.\d+\.\d+[^\s()]*)/)?.[1];
    if (!version) return;
    const html = entry.html
      .slice(mark.index + mark[0].length, marks[i + 1]?.index ?? entry.html.length)
      .replace(/<(h[3-6]) id="[^"]*">([\s\S]*?)<a class="anchor"[^>]*>#<\/a><\/\1>/g, "<$1>$2</$1>")
      .trim();
    out.push({
      version,
      date: said.match(/\((\d{4}-\d{2}-\d{2})\)/)?.[1] ?? "",
      url: mark[1]!.match(/<a href="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? `${REPO}/releases/tag/v${version}`,
      html,
    });
  });
  if (out.length === 0) throw new Error("CHANGELOG.md: no release headings found");
  return (cut = out);
}

// the version the site speaks of: the newest release
export const version = () => releases()[0]!.version;
