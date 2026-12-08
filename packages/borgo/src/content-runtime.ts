// .borgo/content.json, as the render service and borgo export read it: once,
// when a loader first asks, and kept for the life of the process - a new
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

// what `content` of "borgo-framework" reads through
export function installContent(root = process.cwd()): void {
  let cached: BuiltContent | null = null;
  (globalThis as Record<symbol, unknown>)[Symbol.for("borgo.content")] = () => (cached ??= readBuiltContent(join(root, BUILT_CONTENT_PATH)));
}
