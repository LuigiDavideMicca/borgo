<script setup lang="ts">
import { ref, useId } from "vue";
import { shown, type Label } from "../lib/label";

const props = defineProps<{ label: Label; start?: number }>();
const count = ref(props.start ?? 0);
const id = useId();
</script>

<template>
  <section :aria-labelledby="id">
    <h2 :id="id">{{ shown(props.label) }}</h2>
    <button @click="count++">vue {{ count }}</button>
  </section>
</template>

<style scoped>
button { color: rgb(0, 128, 64); }
</style>
