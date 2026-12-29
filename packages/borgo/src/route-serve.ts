// The render service's side of the routes written in TypeScript: one address
// the go front asks (typescript.go), behind the boot key, and a table that is
// made once at boot from .borgo/ts-routes.gen.ts. What is asked for is looked
// up by the whole line it was declared with; a line that is not in the table
// runs nothing.
import { formMessage } from "./forms";
import { reportServerError } from "./internal";
import { declarationOf, isShape, RouteRefusal, routeLine, type RouteContext } from "./route";
import { refusedBy, type Rule, type Rules } from "./rules";
import { nobodysPermissions } from "./given-permissions";
import type { GivenPermissions } from "./permission-types";
import { placeFact, type Tenant } from "./tenants";
import { isUndecided } from "./undecided";
import { sessionStated } from "./util";

export const ROUTE_PATH = "/__borgo/route";
// on every answer that is a route's own: the front passes no other on
export const ROUTE_HEADER = "X-Borgo-Route";
// a call of a component that is drawn to be kept, handed on by the front, and
// what the route read of the request: keepmark.go, keep-server.ts
export const FILL_HEADER = "X-Borgo-Fill";
export const READ_HEADER = "X-Borgo-Read";
// what a 422 names at most, as internal/check's
const MAX_REFUSED = 100;

// what a rule leaves of a value it let through. Made from the rule and not
// copied from the value: a name the shape has not is never read
function kept(rule: Rule, value: unknown): unknown {
  const none = value === undefined || value === null;
  if (rule.kind === "object") return shaped(rule.fields!, value);
  if (rule.kind === "objects") {
    const fields = Object.entries(rule.fields!);
    return none ? [] : (value as unknown[]).map((one) => (one === null && rule.optional ? null : made(fields, one)));
  }
  if (rule.kind === "list") return none ? [] : (value as unknown[]).map((one) => (one === null ? { text: "", bool: false }[rule.of!] ?? 0 : whole(one)));
  return whole(value);
}
// half a character is written as Go reads it: as the sign for one that is none
const whole = (value: unknown) => (typeof value === "string" ? value.toWellFormed() : value);
/** The object a handler is given: the names of the shape, each a property of its own, and no other. */
export const shaped = (rules: Rules, values: unknown): Record<string, unknown> => made(Object.entries(rules), values);
function made(rules: [string, Rule][], values: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, rule] of rules) {
    const value = values && Object.hasOwn(values, name) ? (values as Record<string, unknown>)[name] : undefined;
    if ((value === undefined || value === null) && rule.optional) continue;
    out[name] = kept(rule, value);
  }
  return out;
}

const answer = (status: number, body: string) => new Response(body, { status, headers: { "Content-Type": "application/json", [ROUTE_HEADER]: "1" } });
const refusal = (status: number, error: string, more = {}) => answer(status, JSON.stringify({ error, ...more }));

export type Served = { dev: boolean; report?: typeof reportServerError; say?: (line: string) => void; tenantOf?: (req: Request) => Tenant; permissionsFor?: (req: Request) => GivenPermissions };

// what a handler throws may throw again when it is looked at
const safely = <T>(look: () => T, otherwise: T): T => {
  try {
    return look();
  } catch {
    return otherwise;
  }
};

export function routeServer(entries: readonly (readonly [declared: string, route: unknown, rules?: Rules])[], { dev, report = reportServerError, say = console.error, tenantOf, permissionsFor = nobodysPermissions }: Served): (req: Request, url: URL) => Promise<Response> {
  const table = new Map<string, { pattern: string; params: string[]; session: boolean; rules?: Rules; handler: (context: never) => unknown }>();
  for (const [line, value, rules] of entries) {
    const found = declarationOf(value);
    // the declaration as the module made it, held to the one the build read:
    // the guards by the line, and the body by its rules
    const input = found?.options.input;
    if (!found || routeLine(found.pattern, found.options) !== line || (input && !isShape(input)) || JSON.stringify(input?.rules) !== JSON.stringify(rules)) {
      say(`${line}: the route the module declares is not the one the build read: it is answered 503 until the app is built again`);
      continue;
    }
    const { pattern, options } = found;
    table.set(line, {
      pattern,
      params: [...pattern.matchAll(/\{([^{}.$]+)(?:\.\.\.)?\}/g)].map((one) => one[1]!),
      session: options.session === "required",
      rules: options.input?.rules,
      handler: options.handler,
    });
  }
  return async (req, url) => {
    let read = "-";
    const answered = await serve(req, url, () => void (read = "session"));
    if (req.headers.has(FILL_HEADER)) answered.headers.set(READ_HEADER, read);
    return answered;
  };
  async function serve(req: Request, url: URL, readsSession: () => void): Promise<Response> {
    const route = req.method === "POST" ? table.get(url.searchParams.get("route") ?? "") : undefined;
    if (!route) return new Response("no such route", { status: 404 });
    // whatever the app kept in it, as GetSession reads it: a text too
    const session = sessionStated(req);
    if (route.session) readsSession();
    if (route.session && !session) return refusal(401, "unauthenticated");
    // the first line is the front's: the path and its wildcards
    const asked = await req.text();
    const cut = asked.indexOf("\n");
    let said: { at: string; params: Record<string, string> };
    try {
      said = JSON.parse(asked.slice(0, cut));
    } catch {
      return new Response("not asked as the front asks", { status: 400 });
    }
    let input: unknown;
    if (route.rules) {
      let sent: unknown;
      try {
        sent = JSON.parse(asked.slice(cut + 1));
      } catch {
        return refusal(400, "the body is not JSON");
      }
      if (typeof sent !== "object" || sent === null || Array.isArray(sent)) return refusal(400, "the body is not a JSON object");
      const codes = refusedBy(route.rules, sent, MAX_REFUSED);
      if (codes) return refusal(422, "some fields are not acceptable", { fields: Object.fromEntries(Object.entries(codes).map(([name, code]) => [name, formMessage(code)])), codes });
      input = shaped(route.rules, sent);
    }
    try {
      const { can, canEach } = permissionsFor(req);
      const context = {
        input,
        params: Object.fromEntries(route.params.map((name) => [name, said.params[name] ?? ""])),
        get session() {
          readsSession();
          return session ? session.value : null;
        },
        signal: req.signal,
        can,
        canEach,
        ...placeFact(tenantOf?.(req)),
      } as unknown as RouteContext<string, never, undefined>;
      const answered = await route.handler(context as never);
      if (answered instanceof Response) throw new TypeError(`${route.pattern} answered a Response: a route returns what is written as JSON, and refuses with throw refuse(status, message)`);
      return answer(200, JSON.stringify(answered) ?? "null");
    } catch (error) {
      if (safely(() => error instanceof RouteRefusal, false)) return refusal((error as RouteRefusal).status, (error as RouteRefusal).message);
      if (req.signal.aborted) return new Response(null, { status: 499 });
      // a permission nobody decided: the reason is in the front's log
      if (safely(() => isUndecided(error), false)) {
        const later = refusal(503, "this could not be decided now; retry in a moment");
        later.headers.set(ROUTE_HEADER, "later");
        return later;
      }
      safely(() => console.error(error), undefined);
      // the visitor's address, and none of what the two processes say to each other
      const { at } = said;
      report(error, { request: new Request(new URL(at.startsWith("/") && !at.startsWith("//") ? at : "/", "http://localhost"), { method: route.pattern.slice(0, route.pattern.indexOf(" ")) }) });
      return refusal(500, "internal server error", dev ? { dev: safely(() => (error instanceof Error ? error.message : String(error)), "what was thrown cannot be shown") } : {});
    }
  }
}
