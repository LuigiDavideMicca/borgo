import { mount } from "svelte";
import Counter from "./components/Counter.svelte";

const target = document.getElementById("svelte-demo");
if (target) mount(Counter, { target });
