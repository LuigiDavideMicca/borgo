// no react in the browser: four entries of client/, one per way of writing a widget
export const hydrate = false;
export const scripts = ["vue", "solid", "svelte", "vanilla"];

export default function Index() {
  return (
    <main>
      <h1>widgets</h1>
      <div id="vue-demo" />
      <div id="solid-demo" />
      <div id="svelte-demo" />
      <div data-vanilla />
    </main>
  );
}
