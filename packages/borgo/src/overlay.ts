// The page borgo dev answers when a render fails, and the panel the dev
// client lays over a page when the browser's side fails: the same markup,
// made here from a DevError. Dev only - server.ts and serve-entry.ts reach
// this file behind their `dev` switch, and the client never imports it.
import { DIFF_SIGNS, agentText, devToken, recordError, type DevAudience, type DevError, type DevErrorKind } from "./dev-errors";
import { wireOverlay } from "./client-overlay";

const escapeHtml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const TITLES: Record<DevErrorKind, string> = {
  render: "error while rendering",
  client: "error in the browser",
  rejection: "unhandled rejection",
  hydration: "the page the browser built is not the one the server sent",
  build: "the build failed",
  difference: "the page Intarsio drew is not the one react-dom draws",
  unsent: "the page asks for a script that no browser is sent",
};

export const OVERLAY_CSS =
  ".borgo-ov{background:#221b16;color:#f5ead9;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:14px;line-height:1.5}" +
  ".borgo-ov *{box-sizing:border-box}" +
  ".borgo-ov .wrap{max-width:60rem;margin:0 auto;padding:2.5rem 1.5rem}" +
  ".borgo-ov .mark{color:#d9825f;font-weight:bold;letter-spacing:.05em}" +
  ".borgo-ov .kind{color:#b5a08f;margin:1rem 0 .25rem}" +
  ".borgo-ov h1{font-size:1.15rem;color:#e8a07e;margin:0 0 .5rem;white-space:pre-wrap;overflow-wrap:anywhere;font-weight:600}" +
  ".borgo-ov .cause{color:#d7c4b0;margin:.15rem 0 0 1rem;white-space:pre-wrap;overflow-wrap:anywhere}" +
  ".borgo-ov .meta{color:#b5a08f;margin:.75rem 0}" +
  ".borgo-ov .meta b{color:#f5ead9;font-weight:600}" +
  ".borgo-ov .code{background:#1a140f;border:1px solid #3d2f24;border-radius:8px;margin:1rem 0;overflow-x:auto}" +
  ".borgo-ov .where{display:flex;gap:.75rem;align-items:center;justify-content:space-between;padding:.5rem .9rem;border-bottom:1px solid #3d2f24;color:#d7c4b0}" +
  ".borgo-ov table{border-collapse:collapse;width:100%}" +
  ".borgo-ov td{padding:0 .9rem;white-space:pre;vertical-align:top}" +
  ".borgo-ov td.n{color:#7d6a5b;text-align:right;user-select:none;width:1%}" +
  ".borgo-ov tr.hit td{background:#3a2219;color:#fff}" +
  ".borgo-ov tr.hit td.n{color:#e8a07e}" +
  ".borgo-ov .diff{padding:.6rem .9rem;margin:0;white-space:pre;overflow-x:auto}" +
  ".borgo-ov .add{color:#9ccf9a}.borgo-ov .del{color:#ef9a8a}" +
  ".borgo-ov ol{list-style:none;padding:.4rem 0;margin:0}" +
  ".borgo-ov li{padding:.1rem .9rem;color:#8f7c6c;overflow-wrap:anywhere}" +
  ".borgo-ov li.app{color:#f5ead9}" +
  ".borgo-ov button{font:inherit;background:#2c221b;border:1px solid #5a4636;color:#f5ead9;border-radius:6px;padding:.3rem .8rem;cursor:pointer}" +
  ".borgo-ov button:hover{border-color:#d9825f}" +
  ".borgo-ov button:focus-visible{outline:2px solid #d9825f;outline-offset:2px}" +
  ".borgo-ov .bar{display:flex;gap:.6rem;flex-wrap:wrap;margin:1rem 0}" +
  ".borgo-ov .foot{color:#b5a08f}" +
  ".borgo-ov details{margin:1rem 0}.borgo-ov summary{cursor:pointer;color:#b5a08f}" +
  ".borgo-ov pre.text{background:#1a140f;border:1px solid #3d2f24;border-radius:8px;padding:.8rem;white-space:pre-wrap;overflow-wrap:anywhere;user-select:all}";

// the panel: markup with no script and no handler in it. client-overlay.ts
// finds the buttons by their data attributes
// `nonce`: for the panel's <style>, under a policy that asks for one
export function overlayPanel(e: DevError, nonce = ""): string {
  const open = (file: string, line: number, column: number, label: string) =>
    `<button type="button" data-borgo-open="${escapeHtml(`${file}|${line}|${column}`)}">${label}</button>`;
  const parts: string[] = [
    `<div class="wrap">`,
    `<div class="mark">⌂ borgo</div>`,
    `<div class="kind">${escapeHtml(TITLES[e.kind])}${e.code ? ` · <b>${escapeHtml(e.code)}</b>` : ""}${e.reportedBy === "browser" ? " · as the browser reported it" : ""}</div>`,
    `<h1>${escapeHtml(e.name === "Error" ? e.message : `${e.name}: ${e.message}`)}</h1>`,
  ];
  for (const cause of e.causes) parts.push(`<div class="cause">caused by ${escapeHtml(`${cause.name}: ${cause.message}`)}</div>`);
  if (e.route) parts.push(`<div class="meta">route <b>${escapeHtml(e.route)}</b></div>`);
  if (e.source) {
    parts.push(
      `<div class="code"><div class="where"><span>${escapeHtml(`${e.source.file}:${e.source.line}:${e.source.column}`)}</span>${open(e.source.file, e.source.line, e.source.column, "open in editor")}</div><table>`,
    );
    for (const { line, text } of e.source.lines) {
      parts.push(`<tr${line === e.source.line ? ' class="hit"' : ""}><td class="n">${line}</td><td>${escapeHtml(text) || " "}</td></tr>`);
    }
    parts.push(`</table></div>`);
  }
  if (e.hydration) {
    parts.push(`<div class="code"><div class="where"><span>what did not match: <span class="add">+ ${DIFF_SIGNS(e.kind).plus}</span>, <span class="del">- ${DIFF_SIGNS(e.kind).minus}</span></span></div><pre class="diff">`);
    for (const line of e.hydration) {
      const sign = /^\s*\+\s/.test(line) ? "add" : /^\s*-\s/.test(line) ? "del" : "";
      parts.push(sign ? `<span class="${sign}">${escapeHtml(line)}</span>\n` : `${escapeHtml(line)}\n`);
    }
    parts.push(`</pre></div>`);
  }
  if (e.frames.length > 0) {
    parts.push(`<div class="code"><ol>`);
    for (const frame of e.frames.slice(0, 15)) {
      parts.push(`<li${frame.app ? ' class="app"' : ""}>${escapeHtml(`${frame.fn ? `${frame.fn}  ` : ""}${frame.file}:${frame.line}:${frame.column}`)}</li>`);
    }
    parts.push(`</ol></div>`);
  }
  parts.push(
    `<div class="bar"><button type="button" data-borgo-copy>copy for an agent</button><button type="button" data-borgo-dismiss>dismiss</button></div>`,
    `<details><summary>the same as text</summary><pre class="text">${escapeHtml(agentText(e))}</pre></details>`,
    `<p class="foot">docs: ${escapeHtml(e.docs)} · this appears in dev only · the same record is at /__borgo/dev/errors.json</p>`,
    `</div>`,
  );
  return `<style${nonce ? ` nonce="${escapeHtml(nonce)}"` : ""}>${OVERLAY_CSS}</style><div class="borgo-ov">${parts.join("")}</div>`;
}

// a value inside a <script type="application/json">: nothing in it ends the element
const scriptJson = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");

// `request`: what was asked for, when the failure was a request's.
// `nonce`: the policy's, when the app's own BORGO_CSP asks for one in dev
// `full`: the caller is the developer (dev-errors.ts, devAudience). Anybody
// else is told what failed, with no folder of this machine in it and nothing
// of the source, and is given no token; a stranger, not even what failed
export function overlayHtml(
  error: unknown,
  request?: Request | { kind?: DevErrorKind; route?: string; nonce?: string },
  root = process.cwd(),
  requestNonce = "",
  full: DevAudience = true,
): string {
  let context: { kind: DevErrorKind; route?: string } = { kind: "render" };
  let nonce = requestNonce;
  if (request instanceof Request) {
    let path = request.url;
    try {
      const url = new URL(request.url);
      path = url.pathname + url.search;
    } catch {}
    context = { kind: "render", route: `${request.method} ${path}` };
  } else if (request) {
    context = { kind: request.kind ?? "render", route: request.route };
    nonce = request.nonce ?? "";
  }
  const record = recordError(error, context, root);
  const attr = nonce ? ` nonce="${escapeHtml(nonce)}"` : "";
  if (full !== true) {
    const spelled = [root, root.replaceAll("\\", "/")];
    const what = spelled.reduce((text, folder) => text.replaceAll(folder, "."), record.name === "Error" ? record.message : `${record.name}: ${record.message}`);
    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>error · borgo</title>
    <style${attr}>body { margin: 0; background: #221b16; color: #f5ead9; font-family: ui-monospace, monospace; padding: 2.5rem 1.5rem; } h1 { font-size: 1.15rem; color: #e8a07e; white-space: pre-wrap; overflow-wrap: anywhere; } p { color: #b5a08f; }</style>
  </head>
  <body>
    <p>⌂ borgo · ${escapeHtml(TITLES[record.kind])}</p>
    ${
      full === "stranger"
        ? "<h1>What failed is not said at this address: it is a name this app does not know.</h1>\n    <p>Open the page at localhost, or give the name to the app as BORGO_ORIGIN.</p>"
        : `<h1>${escapeHtml(what)}</h1>\n    <p>The place in the source is shown on the machine that runs borgo dev, at a loopback address.</p>`
    }
    <script${attr}>
      new EventSource("/__borgo/dev").onmessage = (e) => {
        const m = JSON.parse(e.data);
        if ((m.type === "reload" || m.type === "js") && (!m.stamp || m.stamp > performance.timeOrigin)) location.reload();
      };
    </script>
  </body>
</html>`;
  }
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>error · borgo</title>
    <style${attr}>body { margin: 0; background: #221b16; }</style>
  </head>
  <body>
    ${overlayPanel(record, nonce)}
    <script type="application/json" id="borgo-error"${attr}>${scriptJson({ token: devToken, text: agentText(record) })}</script>
    <script${attr}>
      (() => {
        const data = JSON.parse(document.getElementById("borgo-error").textContent);
        (${wireOverlay.toString()})(document, data.token, data.text);
        // the go front's event stream; reconnection is the browser's
        new EventSource("/__borgo/dev").onmessage = (e) => {
          const m = JSON.parse(e.data);
          if (m.type === "reload" && (!m.stamp || m.stamp > performance.timeOrigin)) return location.reload();
          if (m.type === "js" && (!m.stamp || m.stamp > performance.timeOrigin)) location.reload();
        };
      })();
    </script>
  </body>
</html>`;
}
