// the spec rewrites this file to mend it: the line that throws is the sixth
export default function Broken() {
  const state: { mended?: boolean } = {};
  if (!state.mended) {
    const cause = new Error("the cause below it");
    throw new Error("the render broke", { cause });
  }
  return <h1>mended</h1>;
}
