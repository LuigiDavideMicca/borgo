// The render service's side of the routes written in TypeScript: one address
// the go front asks (typescript.go), behind the boot key, and a table that is
// made once at boot from .borgo/ts-routes.gen.ts. What is asked for is looked
// up by the whole line it was declared with; a line that is not in the table
// runs nothing.
import { formMessage } from "./forms";
import { reportServerError } from "./internal";
import { declarationOf, RouteRefusal, routeLine, type RouteContext } from "./route";
import { refusedBy, type Rule, type Rules } from "./rules";
import { placeFact, type Tenant } from "./tenants";
import { sessionFrom } from "./util";

export const ROUTE_PATH = "/__borgo/route";
// on every answer that is a route's own: the front passes no other on
export const ROUTE_HEADER = "X-Borgo-Route";
// what a 422 names at most, as internal/check's
const MAX_REFUSED = 100;

// what a rule leaves of a value it let through. Made from the rule and not
// copied from the value: a name the shape has not is never read
function kept(rule: Rule, value: unknown): unknown {
  const none = value === undefined || value === null;
  if (rule.kind === "object") return shaped(rule.fields!, value);
  if (rule.kind === "objects") return none ? [] : (value as unknown[]).map((one) => (one === null && rule.optional ? null : shaped(rule.fields!, one)));
  if (rule.kind === "list") return none ? [] : (value as unknown[]).map((one) => one ?? { text: "", bool: false }[rule.of!] ?? 0);
  return value;
}
/** The object a handler is given: the names of the shape, each a property of its own, and no other. */
export function shaped(rules: Rules, values: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, rule] of Object.entries(rules)) {
    const value = values && Object.hasOwn(values, name) ? (values as Record<string, unknown>)[name] : undefined;
    if ((value === undefined || value === null) && rule.optional) continue;
    out[name] = kept(rule, value);
  }
  return out;
}

const answer = (status: number, body: string) => new Response(body, { status, headers: { "Content-Type": "application/json", [ROUTE_HEADER]: "1" } });
const refusal = (status: number, error: string, more = {}) => answer(status, JSON.stringify({ error, ...more }));

export type Served = { dev: boolean; report?: typeof reportServerError; say?: (line: string) => void; tenantOf?: (req: Request) => Tenant };

export function routeServer(entries: readonly (readonly [string, unknown])[], { dev, report = reportServerError, say = console.error, tenantOf }: Served): (req: Request, url: URL) => Promise<Response> {
  const table = new Map<string, { pattern: string; params: string[]; session: boolean; rules?: Rules; handler: (context: never) => unknown }>();
  for (const [line, value] of entries) {
    const found = declarationOf(value);
    // the declaration as the module made it, held to the one the build read
    if (!found || routeLine(found.pattern, found.options) !== line) {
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
    const route = req.method === "POST" ? table.get(url.searchParams.get("route") ?? "") : undefined;
    if (!route) return new Response("no such route", { status: 404 });
    const session = sessionFrom(req, true);
    if (route.session && !session) return refusal(401, "unauthenticated");
    let input: unknown;
    if (route.rules) {
      let sent: unknown;
      try {
        sent = JSON.parse(await req.text());
      } catch {
        return refusal(400, "the body is not JSON");
      }
      if (typeof sent !== "object" || sent === null || Array.isArray(sent)) return refusal(400, "the body is not a JSON object");
      const codes = refusedBy(route.rules, sent, MAX_REFUSED);
      if (codes) return refusal(422, "some fields are not acceptable", { fields: Object.fromEntries(Object.entries(codes).map(([name, code]) => [name, formMessage(code)])), codes });
      input = shaped(route.rules, sent);
    }
    try {
      const context = {
        input,
        params: Object.fromEntries(route.params.map((name) => [name, url.searchParams.get(`p.${name}`) ?? ""])),
        session,
        signal: req.signal,
        ...placeFact(tenantOf?.(req)),
      } as unknown as RouteContext<string, never, undefined>;
      const said = await route.handler(context as never);
      if (said instanceof Response) throw new TypeError(`${route.pattern} answered a Response: a route returns what is written as JSON, and refuses with throw refuse(status, message)`);
      return answer(200, JSON.stringify(said) ?? "null");
    } catch (error) {
      if (error instanceof RouteRefusal) return refusal(error.status, error.message);
      if (req.signal.aborted) return new Response(null, { status: 499 });
      console.error(error);
      // the visitor's address, and none of what the two processes say to each other
      const at = url.searchParams.get("at") ?? "/";
      report(error, { request: new Request(new URL(at.startsWith("/") && !at.startsWith("//") ? at : "/", "http://localhost"), { method: route.pattern.slice(0, route.pattern.indexOf(" ")) }) });
      return refusal(500, "internal server error", dev ? { dev: error instanceof Error ? error.message : String(error) } : {});
    }
  };
}
