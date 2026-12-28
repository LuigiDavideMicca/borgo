// what a module holds for as long as it is not run again
const at = Math.random().toString(36).slice(2);
export const opened = () => `module ${at}`;
