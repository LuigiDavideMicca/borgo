import "./vanilla.css";

// no framework: the document the server rendered, and the dom
for (const target of document.querySelectorAll<HTMLElement>("[data-vanilla]")) {
  const button = document.createElement("button");
  button.dataset.testid = "vanilla-button";
  let count = 0;
  const draw = () => (button.textContent = `vanilla ${count}`);
  button.addEventListener("click", () => {
    count++;
    draw();
  });
  draw();
  target.append(button);
}
document.documentElement.dataset.vanillaRuns = String(Number(document.documentElement.dataset.vanillaRuns ?? 0) + 1);
