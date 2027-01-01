import { readFileSync, readdirSync } from "node:fs";

const NOT_SOURCES = /^(?:public|dist|e2e|tests?)$/;

// Whether a source of the app says yes, as far as its text goes, before
// anything is bundled. What cannot be read - a folder of a database's user
// beside the sources - is passed over, and no build stops at it
export function someSource(root: string, says: (text: string, path: string) => boolean): boolean {
  const readable = <T>(read: () => T, otherwise: T): T => {
    try {
      return read();
    } catch {
      return otherwise;
    }
  };
  const look = (dir: string, depth: number): boolean =>
    readable(() => readdirSync(dir, { withFileTypes: true }), []).some((entry) => {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return depth < 16 && entry.name !== "node_modules" && !entry.name.startsWith(".") && !(depth === 0 && NOT_SOURCES.test(entry.name)) && look(path, depth + 1);
      return entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(?:test|spec|d)\.[cm]?[jt]sx?$/.test(entry.name) && says(readable(() => readFileSync(path, "utf8"), ""), path);
    });
  return look(root, 0);
}
