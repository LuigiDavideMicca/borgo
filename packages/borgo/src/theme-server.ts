// The server half of theme.ts: the form post that works without javascript.
// A <ThemeToggle /> on a page that ships no script is a form; its buttons
// post theme=light|dark|system, or a theme of
// theme.ts's own, here, and the answer sets the cookie and
// sends the visitor back to the page they were on, now in that theme.
import { foreignOrigin, readBodyWithin } from "./util";
import { THEME_COOKIE, THEME_MAX_AGE, isTheme, safeBack, settingsOf, themeRules } from "./theme";

// a theme and a path back: a form of two fields, never more than this
const THEME_BODY_LIMIT = 4096;

const plain = (body: string, status: number, headers: Record<string, string> = {}) =>
  new Response(body + "\n", { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers } });

// The page the post came from, read off Referer when the form did not say:
// a path of the host asked for, or nothing. Same-origin posts carry it under
// borgo's Referrer-Policy (strict-origin-when-cross-origin)
function refererBack(req: Request): string | null {
  const referer = req.headers.get("referer");
  if (!referer) return null;
  let from: URL;
  try {
    from = new URL(referer);
  } catch {
    return null;
  }
  const asked = (req.headers.get("host") ?? new URL(req.url).host).toLowerCase();
  if (from.host.toLowerCase() !== asked) return null;
  return safeBack(from.pathname + from.search);
}

// cookieAttrs: the attributes borgo_csrf is set with (Path, SameSite, and
// Secure where the app is served over https), so the two cookies agree
export async function answerThemePost(req: Request, cookieAttrs: string): Promise<Response> {
  if (req.method !== "POST") return plain("method not allowed", 405, { Allow: "POST" });
  // another site cannot pick this visitor's colours: by the browser's own word
  if (foreignOrigin(req)) return plain("a theme is chosen from a page of this site", 403);
  const bytes = req.body ? await readBodyWithin(req.body, THEME_BODY_LIMIT) : new Uint8Array();
  if (bytes === null) return plain("request body too large for a choice of theme", 413);
  const form = new URLSearchParams(new TextDecoder().decode(bytes));
  const theme = form.get("theme");
  if (!isTheme(theme)) return plain(`theme must be ${themeRules(settingsOf()).themes.map((name) => JSON.stringify(name)).join(", ")}`, 400);
  const back = safeBack(form.get("back")) ?? refererBack(req) ?? "/";
  return new Response(null, {
    status: 303,
    headers: {
      Location: back,
      "Cache-Control": "no-store",
      // not HttpOnly: the island that flips the theme without a reload writes
      // the same cookie from the page. It holds one of three words
      "Set-Cookie": `${THEME_COOKIE}=${theme}; ${cookieAttrs}; Max-Age=${THEME_MAX_AGE}`,
    },
  });
}
