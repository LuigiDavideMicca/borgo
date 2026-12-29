<script setup lang="ts">
import { ref } from "vue";
defineProps<{ text: string; rows?: string[] }>();
const n = ref(0);
</script>

<template>
  <div class="say">
    <p :title="text">{{ text }}</p>
    <i v-for="row in rows">{{ row }}</i>
    <slot>nothing in the slot</slot>
    <button @click="n++">sayvue {{ n }}</button>
  </div>
</template>
