import { describe, expect, test } from "bun:test";
import { createContext, createElement, useContext } from "react";
import { renderToReadableStream } from "react-dom/server";
import { registerCsrf } from "../src/internal";
import type { Head, PageModule, Route } from "../src/router";
import { createSecurity, prepareShell, renderPage, type RenderPageOptions } from "../src/util";

// docs/design/security-tests.md, group 6c and 6d. A document is written from
// data - a param, a query, a search box, the frontmatter of a file - and none
// of it may be markup: not in the head, not in the body, and not in the
// scripts that carry the page's props, where the way out is not a tag but
// the end of the script. A real render of a real document, read back as the
// browser reads it: with HTMLRewriter, a parser, and never a pattern.

const SHELL =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shell</title></head>' +
  '<body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>';

// every way text tries to become markup, or to end the script it is carried in
const HOSTILE = [
  `"><script>window.pwned=1</script>`,
  `'><img src=x onerror=window.pwned=1>`,
  `</title><script>window.pwned=1</script>`,
  `</script><script>window.pwned=1</script>`,
  `</SCRIPT><svg onload=window.pwned=1>`,
  `<!--<script>window.pwned=1//--></script>`,
  `--><script>window.pwned=1</script>`,
  `<script>window.pwned=1`,
  `]]><script>window.pwned=1</script>`,
  `${String.fromCharCode(0x2028)}window.pwned=1${String.fromCharCode(0x2029)}`,
  `" onmouseover="window.pwned=1`,
  `javascript:window.pwned=1`,
  `&lt;script&gt;window.pwned=1&lt;/script&gt;`,
  `<meta http-equiv="refresh" content="0;url=https://evil.example">`,
  `<base href="https://evil.example/">`,
  `{{constructor.constructor('window.pwned=1')()}}`,
  `\\"}</script><script>window.pwned=1</script>`,
];

registerCsrf({ createElement, createContext, useContext });

const route = (module: Partial<PageModule>): Route => ({ pattern: "/search/:term", file: "search/[term].tsx", module: { default: () => null, ...module } as PageModule, layouts: [] });

const options = (over: Partial<RenderPageOptions>): RenderPageOptions => {
  let n = 0;
  return {
    dev: false,
    shell: prepareShell(SHELL, false),
    security: createSecurity(false, {}),
    csrfCookieAttrs: "Path=/; SameSite=Lax",
    runLoader: async () => ({}),
    compose: (_route, props) => createElement("main", null, createElement("h1", null, String((props as { said?: string }).said ?? ""))),
    renderToStream: (element, init) => renderToReadableStream(element as never, init) as never,
    randomToken: () => `nonce${n++}`,
    onError: () => {},
    ...over,
  } as RenderPageOptions;
};

// the text of an element as the parser hands it over is still escaped: what a reader sees of it
const shown = (text: string) =>
  text.replace(/&(lt|gt|quot|amp|#x27|#39);/g, (_, name: string) => ({ lt: "<", gt: ">", quot: '"', amp: "&", "#x27": "'", "#39": "'" })[name]!);

// the document as a browser's parser sees it
async function parsed(html: string) {
  const scripts: { attrs: Record<string, string>; text: string }[] = [];
  const elements: { tag: string; attrs: Record<string, string> }[] = [];
  let title = "";
  let open: { attrs: Record<string, string>; text: string } | null = null;
  await new HTMLRewriter()
    .on("*", {
      element(e) {
        const attrs = Object.fromEntries([...e.attributes]);
        elements.push({ tag: e.tagName, attrs });
        if (e.tagName === "script") {
          open = { attrs, text: "" };
          scripts.push(open);
        }
      },
    })
    .on("script", {
      text(t) {
        if (open) open.text += t.text;
      },
    })
    .on("title", {
      text(t) {
        title += t.text;
      },
    })
    .transform(new Response(html))
    .text();
  return { scripts, elements, title };
}

async function document(said: string, module: Partial<PageModule> = {}, over: Partial<RenderPageOptions> = {}) {
  const req = new Request(`http://app.test/search/${encodeURIComponent(said)}?q=${encodeURIComponent(said)}`);
  const res = await renderPage(req, route(module), { term: said }, 200, options({ runLoader: async () => ({ said, list: [said], nested: { [said]: said } }), ...over }), undefined, []);
  const nonce = /'nonce-([^']+)'/.exec(res.headers.get("content-security-policy") ?? "")?.[1] ?? "";
  return { res, html: await res.text(), nonce };
}

describe("text from a request is text in the document", () => {
  test.each(HOSTILE)("%j in a param, the query and the loader's data makes no element and no script", async (said) => {
    const head = (props: { said: string }): Head => ({
      title: `Results for ${props.said}`,
      meta: [
        { name: "description", content: props.said },
        { property: "og:title", content: props.said },
        // a name that is no attribute name, and a handler: neither is written
        { [`data-x ${props.said}`]: "1", onload: "window.pwned=1", name: "x", content: "y" },
      ],
      links: [
        { rel: "canonical", href: `/search/${props.said}` },
        { rel: "alternate", hreflang: props.said, href: "/it/cerca" },
      ],
      lang: props.said,
      jsonLd: { "@context": "https://schema.org", "@type": "SearchResultsPage", name: props.said, about: [props.said] },
    });
    const { html, nonce } = await document(said, { head: head as never });
    const doc = await parsed(html);

    // every script of the document is one borgo wrote: it carries this answer's nonce, or it is data
    expect(nonce).not.toBe("");
    for (const script of doc.scripts) {
      const type = script.attrs.type ?? "";
      const isData = type === "application/ld+json" || type === "application/json";
      expect([said, isData || script.attrs.nonce === nonce]).toEqual([said, true]);
      // and no script's text says what the data said in a way that would run
      if (!isData && !script.attrs.src) expect([said, /(^|[^\\"\w])window\.pwned=1/.test(script.text.replace(/"(?:[^"\\]|\\.)*"/g, '""'))]).toEqual([said, false]);
    }
    // nothing the data named became an element or an attribute
    for (const el of doc.elements) {
      expect([said, el.tag, ["img", "svg", "base", "iframe", "object", "embed"].includes(el.tag)]).toEqual([said, el.tag, false]);
      for (const name of Object.keys(el.attrs)) expect([said, name, /^on/i.test(name)]).toEqual([said, name, false]);
      if (el.tag === "meta") expect([said, (el.attrs["http-equiv"] ?? "").toLowerCase()]).toEqual([said, ""]);
    }
    // the title, the description and the heading say it, as text
    expect(shown(doc.title)).toBe(`Results for ${said}`);
    expect(shown(doc.elements.find((e) => e.tag === "meta" && e.attrs.name === "description")?.attrs.content ?? "")).toBe(said);
    // a language that is no language tag is not written on <html>
    expect(doc.elements.find((e) => e.tag === "html")?.attrs.lang).toBe("en");
    // a link is an address: one with a scheme that runs code, or a character an address has not, is dropped
    for (const link of doc.elements.filter((e) => e.tag === "link")) {
      expect([said, /^\s*(javascript|data|vbscript):/i.test(link.attrs.href ?? "")]).toEqual([said, false]);
    }
  });

  test.each(HOSTILE)("%j in the props cannot end the script that carries them, and comes back as it went", async (said) => {
    const { html } = await document(said);
    const doc = await parsed(html);
    // the props are one script, and what it holds parses back to what the loader returned
    const carrying = doc.scripts.filter((s) => !s.attrs.src && s.text.includes("__BORGO"));
    expect([said, carrying.length]).toEqual([said, 1]);
    const assigned = /window\.__BORGO_PROPS__\s*=\s*(\{.*?\})\s*;\s*window\./s.exec(carrying[0]!.text) ?? /=\s*(\{.*\})/s.exec(carrying[0]!.text);
    expect([said, assigned !== null]).toEqual([said, true]);
    // read as javascript reads it: the same value, with nothing run on the way
    const scope: { pwned?: number } = {};
    const value = new Function("window", `"use strict"; return (${assigned![1]});`)(scope) as { said: string; list: string[]; nested: Record<string, string> };
    expect(value.said).toBe(said);
    expect(value.list).toEqual([said]);
    expect(Object.keys(value.nested)).toEqual([said]);
    expect(scope.pwned).toBeUndefined();
    // and the raw text never holds what closes a script or opens a comment in one
    for (const script of doc.scripts) {
      if (script.attrs.src) continue;
      expect([said, /<\/script/i.test(script.text), script.text.includes("<!--"), script.text.includes(String.fromCharCode(0x2028)) || script.text.includes(String.fromCharCode(0x2029))]).toEqual([said, false, false, false]);
    }
    // the count of scripts is the shell's and borgo's own: the data added none
    expect([said, doc.scripts.length]).toEqual([said, 2]);
  });

  test("the site, the language and the origin a document is told ride in scripts that data cannot close either", async () => {
    for (const said of HOSTILE) {
      const { html, nonce } = await document(said, {}, {
        site: () => ({ id: "family", origin: "https://family.example", data: { name: said, list: [said] } }),
        i18n: () => ({ lang: "en", messages: { greeting: said, [said]: "key" }, alternates: { it: `/it/${encodeURIComponent(said)}` } }) as never,
      });
      const doc = await parsed(html);
      for (const script of doc.scripts) {
        const isData = (script.attrs.type ?? "") !== "" && script.attrs.type !== "module";
        expect([said, isData || script.attrs.nonce === nonce]).toEqual([said, true]);
        if (script.attrs.src) continue;
        expect([said, /<\/script/i.test(script.text), script.text.includes("<!--")]).toEqual([said, false, false]);
      }
      expect([said, doc.elements.some((e) => ["img", "svg", "base", "iframe"].includes(e.tag))]).toEqual([said, false]);
    }
  });
});
