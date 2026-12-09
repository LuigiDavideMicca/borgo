<script>
  let count = $state(0);
</script>

<button data-testid="svelte-button" onclick={() => count++}>svelte {count}</button>

<style>
  button { font-weight: 700; }
</style>
