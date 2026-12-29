// .borgo/content.json, as the render service and borgo export read it: parsed
// once, when a loader first asks, and kept for the life of the process - a new
// build is a new process, in dev as in production.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONTENT_DATE_KEY, type BuiltContent } from "./content";

export const BUILT_CONTENT_PATH = ".borgo/content.json";

export function parseContent(text: string): BuiltContent {
  return JSON.parse(text, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value[CONTENT_DATE_KEY] === "string"
      ? new Date(value[CONTENT_DATE_KEY])
      : value,
  ) as BuiltContent;
}

export function readBuiltContent(path: string): BuiltContent {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error("content: the build wrote no .borgo/content.json - the app needs a content.ts, and borgo build run since it was added");
  }
  return parseContent(text);
}

// what `content` of "borgo-framework" reads through. `now`: the file is read
// at boot, though parsed when it is first asked for - a server that is running
// while the next build is made would otherwise read that one's
export function installContent(root = process.cwd(), now = false): void {
  const path = join(root, BUILT_CONTENT_PATH);
  let cached: BuiltContent | null = null;
  let text: string | null = null;
  if (now) {
    try {
      text = readFileSync(path, "utf8");
    } catch {}
  }
  (globalThis as Record<symbol, unknown>)[Symbol.for("borgo.content")] = () => {
    cached ??= text === null ? readBuiltContent(path) : parseContent(text);
    text = null;
    return cached;
  };
}
