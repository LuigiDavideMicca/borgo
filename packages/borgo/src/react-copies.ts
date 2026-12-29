// The packages of an app that come with a react of their own. What a renderer
// of that copy draws says nothing to the one borgo follows (react-contexts.ts):
// a copy loaded before borgo starts is found in the process, one loaded later
// is not, so it is looked for where packages are installed. A package that has
// react inside its own file cannot be seen from outside.
import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};
const real = (dir: string): string | null => {
  try {
    return realpathSync(dir);
  } catch {
    return null;
  }
};

/** The packages under a root that a react other than the root's is given to. */
export function reactCopies(root: string): string[] {
  const top = join(root, "node_modules");
  const own = real(join(top, "react"));
  if (!own) return [];
  const found = new Set<string>();
  const looked = new Set<string>();
  const look = (modules: string, whose: string): void => {
    const at = real(modules);
    if (!at || looked.has(at)) return;
    looked.add(at);
    const react = real(join(modules, "react"));
    if (react && react !== own) found.add(whose);
    for (const name of list(modules)) {
      if (name.startsWith(".") || name === "react") continue;
      for (const one of name.startsWith("@") ? list(join(modules, name)).map((inner) => `${name}/${inner}`) : [name]) {
        look(join(modules, one, "node_modules"), one);
        // (a link into the store of bun or pnpm, where what a package is given stands beside it)
        const home = real(join(modules, one));
        if (home && /[\\/]\.(?:bun|pnpm)[\\/]/.test(home)) look(join(home, one.includes("/") ? "../.." : ".."), one);
      }
    }
  };
  look(top, "the app");
  return [...found].sort();
}

export const copiesSaid = (whose: string[]): string =>
  `${whose.slice(0, 5).join(", ")}${whose.length > 5 ? ` and ${whose.length - 5} more` : ""} ${whose.length === 1 ? "has" : "have"} a react of their own: in what it draws, borgo cannot tell whose page it is, and a question about the visitor may be answered with another's`;
