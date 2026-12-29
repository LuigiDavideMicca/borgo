// one module for the pages' bundle and the islands' (shared, in client.config.ts)
let count = 0;
const listeners = new Set<() => void>();
export const read = () => count;
export const add = () => (count++, listeners.forEach((listener) => listener()));
export const listen = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
