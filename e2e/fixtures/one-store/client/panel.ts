import { add, instance, read, subscribe } from "../lib/store";

// the side of the store that is not React: an entry of client/, bundled apart
// from the pages, on an element the page rendered
const host = document.querySelector<HTMLElement>("[data-panel]");
if (host) {
  const button = document.createElement("button");
  button.type = "button";
  button.id = "entry";
  button.dataset.instance = instance;
  const paint = () => {
    button.textContent = `entry: ${read()}`;
    button.dataset.count = String(read());
  };
  button.addEventListener("click", add);
  subscribe(paint);
  paint();
  host.append(button);
}
