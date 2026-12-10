// A store as a module keeps one: its state is the module's own. An island
// and an entry of client/ that import this file hold the same count only if
// the browser loaded the file once - which is what client.config.ts asks for.
export const instance = `one-store:${Math.random().toString(36).slice(2)}`;

let count = 0;
const listeners = new Set<() => void>();

export const read = () => count;

export function add(): void {
  count++;
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
