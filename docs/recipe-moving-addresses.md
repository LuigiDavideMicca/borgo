# Moving addresses: redirects.ts

A site keeps its old addresses alive when it moves - a renamed route, a section under a new name, a site brought over from another framework, a page that exists in fewer languages than the site. All of it is one file, [`redirects.ts`](pages-and-routing.md#redirects), answered by the go front before anything renders.

**A route renamed, a section moved.** The params of the old address carry over:

```ts
// redirects.ts
import { defineRedirects } from "borgo-framework";

export const redirects = defineRedirects([
  { from: "/projects/[slug]", to: "/work/[slug]", status: 308 },
  { from: "/kb/[...path]", to: "/help/[...path]", status: 308 },
  { from: "/about-us", to: "/about", status: 308 },
]);
```

Ship a new rename as `307` for a while if it may still change: a `308` is remembered by every browser that met it.

**A list made from the content.** The file runs at build, so it can read what the site is made of. A post renamed in its front matter - `formerly: old-slug` - keeps its old address:

```ts
// redirects.ts
import { readdirSync, readFileSync } from "node:fs";
import { defineRedirects } from "borgo-framework";

const moved = readdirSync("content/blog").flatMap((file) => {
  const formerly = /^formerly:\s*(\S+)$/m.exec(readFileSync(`content/blog/${file}`, "utf8"))?.[1];
  return formerly ? [{ from: `/blog/${formerly}`, to: `/blog/${file.replace(/\.md$/, "")}`, status: 308 as const, override: true }] : [];
});

export const redirects = defineRedirects(moved);
```

`/blog/[slug]` is a page, and `/blog/old-slug` is one of its addresses: without `override: true` the build refuses the entry, because it hides whatever the page would have rendered there, and the file has to say so.

**A page not in every language.** On a site with [`i18n.ts`](i18n.md), an article written in English only still has an address under every language, `pages/[lang]/blog/[slug].tsx` answering all of them. Send the missing ones to the language it exists in, for now - `307`, since a translation may arrive:

```ts
// redirects.ts
import { existsSync, readdirSync } from "node:fs";
import { defineRedirects } from "borgo-framework";
import { i18n } from "@/i18n";

const slugs = readdirSync(`content/${i18n.defaultLanguage}`).map((file) => file.replace(/\.md$/, ""));

export const redirects = defineRedirects(
  i18n.languages.flatMap((lang) =>
    slugs
      .filter((slug) => !existsSync(`content/${lang}/${slug}.md`))
      .map((slug) => ({
        from: `/${lang}/blog/${slug}`,
        to: `/${i18n.defaultLanguage}/blog/${slug}`,
        status: 307 as const,
        override: true,
      })),
  ),
);
```

A translated address works the same way: `i18n.href(lang, "/work/[slug]", { slug })` builds the `from` and the `to` of each language, and a list of a few languages times a few pages is a few lines of the file, not a pattern the table needs to understand.

**From Next.js.** An entry of `redirects()` in `next.config` is one entry here. `permanent: true` is `308` and `false` is `307`; `:slug` is `[slug]`, `:path*` is `[[...path]]` and `:path+` is `[...path]`. A param constrained by a regular expression - `:lang(en|it)` - has no form here: write one entry per value, which is what the constraint meant. `has` and `missing`, a redirect that looks at a header or a cookie, is [`middleware.ts`](middleware-and-authorization.md) returning `redirect()`.

**From the reverse proxy.** A `redir` in a Caddyfile or a `return 301` in nginx that names an address of the app can move into the file, where the build checks it against the pages and `borgo export` writes it for a static host; the ones that are about the host - `www.` to the bare domain, `http` to `https` - stay in the proxy, which is where the host is known.
