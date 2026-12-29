import { Island } from "borgo-framework";

export const hydrate = false;

export default function Static() {
  const label = { text: "static", tags: ["</script><b>"] };
  return (
    <main>
      <h1>static</h1>
      <Island name="Svelte" props={{ label, start: 1 }} />
      <Island name="Svelte" props={{ label, start: 5 }} client="idle" />
      <Island name="Vue" props={{ label, start: 2 }} />
      <Island name="Solid" props={{ label, start: 3 }} />
      <Island name="Solid" props={{ label, start: 7 }} />
      <Island name="Away" client="only" />
      <div style={{ height: 3000 }} />
      <div id="far"><Island name="Vue" props={{ label, start: 9 }} client="visible" /><Island name="Solid" props={{ label, start: 8 }} client="visible" /></div>
    </main>
  );
}
