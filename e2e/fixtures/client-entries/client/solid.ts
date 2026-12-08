import { render } from "solid-js/web";
import { Counter } from "./solid/Counter";

const target = document.getElementById("solid-demo");
if (target) render(Counter, target);
