// how many times each component ran, for the spec: a call the compiler cannot see into
const counts: Record<string, number> = {};
export function drawn(name: string): void {
  counts[name] = (counts[name] ?? 0) + 1;
}
if (typeof window !== "undefined") (window as unknown as { __drawn: Record<string, number> }).__drawn = counts;
