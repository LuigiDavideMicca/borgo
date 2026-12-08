import { createApp, defineComponent, h, ref } from "vue";
import Greeting from "./components/Greeting.vue";

// a render function: what Vue's runtime build runs without a template compiler
const Counter = defineComponent({
  setup() {
    const count = ref(0);
    return () => h("button", { "data-testid": "vue-button", onClick: () => count.value++ }, `vue ${count.value}`);
  },
});

const target = document.getElementById("vue-demo");
if (target) createApp({ render: () => [h(Counter), h(Greeting, { name: "sfc" })] }).mount(target);
