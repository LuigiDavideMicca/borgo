// A notice over the page, in the browser: borgo dev's errors, and in any build
// a form refused for its size, whose page stays as it was typed.
export function showOverlay(title: string, detail: string) {
  document.getElementById("borgo-overlay")?.remove();
  const el = document.createElement("div");
  el.id = "borgo-overlay";
  el.style.cssText =
    "position:fixed;inset:0;z-index:99999;background:rgba(34,27,22,.97);color:#f5ead9;" +
    "font-family:ui-monospace,monospace;overflow:auto;padding:3rem 1.5rem";
  const pre = document.createElement("pre");
  pre.textContent = detail;
  pre.style.cssText =
    "background:#1a140f;border:1px solid #3d2f24;border-radius:8px;padding:1rem;" +
    "white-space:pre-wrap;line-height:1.5;max-width:56rem;margin:0 auto";
  const header = document.createElement("div");
  header.style.cssText = "max-width:56rem;margin:0 auto 1rem";
  header.innerHTML =
    '<div style="color:#d9825f;font-weight:bold">⌂ borgo</div>' +
    `<h1 style="font-size:1.2rem;color:#e8a07e;margin:.5rem 0">${title}</h1>` +
    '<button style="position:absolute;top:1rem;right:1.5rem;background:none;border:1px solid #3d2f24;color:#b5a08f;border-radius:6px;padding:.3rem .8rem;cursor:pointer">dismiss</button>';
  // a listener, not an onclick in the markup: the default policy runs no
  // inline script, and a notice nobody can close covers what they had typed
  header.querySelector("button")!.addEventListener("click", () => el.remove());
  el.append(header, pre);
  document.body.appendChild(el);
}
