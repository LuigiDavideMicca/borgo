// What `borgo dev` spent, step by step: the first start, and every rebuild a
// save asks for. The steps are the ones the session runs - "codegen"
// (borgogen and the go env package), "go build", "api start" or "api restart"
// (the old process stopped, the new one answering), "bundle" (the render
// service's build of the pages), "render start" or "render restart" (the rest
// of its boot, until it answers), "css" (a stylesheet compiled in place).
import { fmtMs } from "./colors";

export type StepTime = { step: string; ms: number };

export function createStepTimer(now: () => number = () => performance.now()) {
  let steps: StepTime[] = [];
  const add = (step: string, ms: number) => {
    const spent = Math.max(0, ms);
    const seen = steps.find((s) => s.step === step);
    if (seen) seen.ms += spent;
    else steps.push({ step, ms: spent });
  };
  return {
    add,
    async time<T>(step: string, run: () => Promise<T>): Promise<T> {
      const from = now();
      try {
        return await run();
      } finally {
        add(step, now() - from);
      }
    },
    // the steps since the last take
    take(): StepTime[] {
      const taken = steps;
      steps = [];
      return taken;
    },
  };
}

export type StepTimer = ReturnType<typeof createStepTimer>;

export function timingLine(what: string, totalMs: number, steps: readonly StepTime[]): string {
  const parts = steps.map((s) => `${s.step} ${fmtMs(s.ms)}`).join(", ");
  return `${what} in ${fmtMs(totalMs)}${parts ? ` (${parts})` : ""}`;
}

// the header the render service says its bundle time in, under borgo dev
export const BUNDLE_MS_HEADER = "x-borgo-bundle-ms";
// set by borgo dev for the render service it starts: the session prints the
// timings, with the steps this process cannot see
export const DEV_TIMED_ENV = "BORGO_DEV_TIMED";
