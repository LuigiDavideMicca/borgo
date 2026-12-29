<script lang="ts">
  import { shown, type Label } from "../lib/label";
  import Badge from "../lib/Badge.svelte";

  interface Props { label: Label; start?: number }
  let { label, start = 0 }: Props = $props();
  let count = $state(start);
  const id = $props.id();
</script>

<svelte:head><meta name="from-svelte" content={label.text} /></svelte:head>
<section aria-labelledby={id}>
  <h2 {id}>{shown(label)}</h2>
  <button onclick={() => count++}>svelte {count}</button>
  <Badge />
</section>

<style>
  button { color: rgb(200, 40, 0); }
</style>
