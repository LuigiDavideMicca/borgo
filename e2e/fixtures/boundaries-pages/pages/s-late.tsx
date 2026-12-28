import { Suspense } from "react";
import { Counter } from "../components/kit";

export const hydrate = false;

// parts that come late: before and after React's own reveal delay, two in the other order, one that fails
async function Late({ ms, name }: { ms: number; name: string }) {
  await new Promise((r) => setTimeout(r, ms));
  if (name === "bad") throw new Error("late");
  return <section className={"part-" + name}><Counter name={name} /></section>;
}
const part = (ms: number, name: string) => <Suspense fallback={name === "bad" ? <Counter name="fallback" /> : <i>wait</i>}><Late ms={ms} name={name} /></Suspense>;

export default function Page() {
  return <main><Counter name="shell" />{part(400, "slow")}{part(20, "quick")}{part(160, "middle")}{part(200, "bad")}{part(1500, "last")}</main>;
}
