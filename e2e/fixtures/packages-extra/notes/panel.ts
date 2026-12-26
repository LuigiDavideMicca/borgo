// the dev panel of the fixture's package: drawn in a shadow root of its own
export default function panel(root: HTMLElement, panel: { id: string; title: string }): void {
  const style = document.createElement("style");
  // a rule that would repaint the page, were it not kept in the panel's root
  style.textContent = "h1, p { color: rgb(1, 2, 3); }";
  const line = document.createElement("p");
  line.id = "notes-panel";
  line.textContent = `the panel ${panel.id} (${panel.title}) of package notes`;
  root.append(style, line);
}
