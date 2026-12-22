import type { I18nPayload } from "./i18n";
import type { Head } from "./router";

// The head of a page in a language: its lang on <html> unless it names one,
// and for a localized route an alternate per language and an x-default,
// unless the page wrote its own - a page that knows it exists in fewer
// languages says so with its own links, and the automatic ones step aside.
export function localizeHead(head: Head, payload: I18nPayload | null): Head {
  if (!payload) return head;
  const out: Head = { ...head, lang: head.lang ?? payload.lang };
  const own = (head.links ?? []).some((l) => String(l.rel ?? "").toLowerCase() === "alternate" && l.hreflang !== undefined);
  if (payload.alternates && !own) {
    const origin = payload.origin ?? "";
    out.links = [
      ...(head.links ?? []),
      ...Object.entries(payload.alternates).map(([hreflang, path]) => ({ rel: "alternate", hreflang, href: origin + path })),
    ];
  }
  if (payload.feeds?.length) {
    const written = new Set((out.links ?? []).map((l) => String(l.href ?? "")));
    out.links = [...(out.links ?? []), ...payload.feeds.filter((f) => !written.has(String(f.href)))];
  }
  return out;
}
