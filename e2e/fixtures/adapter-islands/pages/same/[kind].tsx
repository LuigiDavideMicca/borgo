import { Suspense } from "react";
import { Island } from "borgo-framework";

export const hydrate = false;
export const prerender = true;
export const prerenderPaths = () => [{ kind: "Word-late" }, { kind: "Late-first" }];
export const loader = ({ params }: any) => {
  const [name, when] = params.kind.split("-");
  return { name, when };
};

// the skeleton of a part and its content draw an island in the same place of the tree
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function Denied(): never {
  throw new Error("denied");
}
async function Slow(): Promise<any> {
  await wait(60);
  return <i>slow</i>;
}
async function Guarded({ name, denied }: any): Promise<any> {
  await wait(40);
  return <><Island name={name} props={{ text: "part" }} />{denied ? <Denied /> : <b>in</b>}</>;
}

export default function Same({ name, when }: any) {
  const skeleton = <><Island name={name} props={{ text: "skeleton" }} /><b>…</b></>;
  return (
    <main>
      <h1>same</h1>
      <Suspense fallback={skeleton}>{when === "first" ? <><Island name={name} props={{ text: "part" }} /><Slow /></> : <Guarded name={name} denied={when === "denied"} />}</Suspense>
    </main>
  );
}
