import { Suspense } from "react";
import { Island } from "borgo-framework";

export const hydrate = false;

async function Slow() {
  await new Promise((r) => setTimeout(r, 400));
  return <Island name="Late" props={{ text: "late" }} />;
}

export default function Stream() {
  return <main><h1>stream</h1><Suspense fallback={<p>wait</p>}><Slow /></Suspense></main>;
}
