import { cache } from "borgo-framework/cache";

// how many times the "database" was asked, in the life of the process: the
// page writes it, and the spec reads it to see that one request asked once
export const asked = { times: 0 };

export const loadDeps = cache(async (): Promise<string[]> => {
  asked.times++;
  await new Promise((r) => setTimeout(r, 15));
  return ["react", "react-dom", "oxc-parser"];
});

export const double = cache((n: number): { n: number } => ({ n: n * 2 }));
