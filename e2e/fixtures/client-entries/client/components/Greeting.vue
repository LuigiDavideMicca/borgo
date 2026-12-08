<script setup lang="ts">
import { ref } from "vue";
const props = defineProps<{ name: string }>();
const times = ref(0);
</script>

<template>
  <p data-testid="vue-sfc" @click="times++">hello {{ props.name }} {{ times }}</p>
</template>
