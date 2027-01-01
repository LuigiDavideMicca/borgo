<script lang="ts">
  import { onMount } from "svelte";
  import { add, listen, read } from "../lib/store";
  import { env } from "../env";
  let n = $state(0);
  onMount(() => listen(() => (n = read())));
</script>

<button id="theirs" onclick={add}>theirs {n}</button> <i id="env">{env.BORGO_PUBLIC_NAME}</i>
