<script>
  let { text } = $props();
  let n = $state(0);
</script>
<button class="late" onclick={() => n++}>{text} {n}</button>
<style>.late { color: rgb(10, 20, 30); }</style>
