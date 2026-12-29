<script lang="ts">
  let { text, rows = [], ...rest }: { text: string; rows?: string[]; [more: string]: unknown } = $props();
  let n = $state(0);
</script>

<div class="say">
  <p title={text}>{text}</p>
  {#each rows as row}<i>{row}</i>{/each}
  <section {...rest}></section>
  <button onclick={() => n++}>saysvelte {n}</button>
</div>
