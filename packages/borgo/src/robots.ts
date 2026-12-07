// robots.ts at the app root: what /robots.txt says to crawlers, Next's
// app/robots.ts in shape. BORGO_NOINDEX still answers before it: a staging
// copy turns every crawler away whatever this file says.

export type RobotsRule = {
  // "*" when absent
  userAgent?: string | readonly string[];
  allow?: string | readonly string[];
  disallow?: string | readonly string[];
  crawlDelay?: number;
};

export type RobotsConfig = {
  rules: RobotsRule | readonly RobotsRule[];
  // absolute addresses; the site's own /sitemap.xml when sitemap.ts exists
  // and this is absent, none with false
  sitemap?: string | readonly string[] | false;
  host?: string;
};

export type Robots = RobotsConfig;

const list = (v: string | readonly string[] | undefined): readonly string[] => (v === undefined ? [] : typeof v === "string" ? [v] : v);
const hasControl = (s: string) => [...s].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);

// RFC 9309's product token, and the * that names every crawler
const USER_AGENT = /^(\*|[A-Za-z0-9_-]+)$/;

function checkRule(rule: RobotsRule, at: string): void {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) throw new Error(`${at} is not an object { userAgent?, allow?, disallow? }`);
  const strings = (name: string, v: unknown) => {
    if (v === undefined) return;
    if (typeof v !== "string" && !(Array.isArray(v) && v.every((x) => typeof x === "string"))) throw new Error(`${at}.${name} is a string or a list of strings`);
  };
  strings("userAgent", rule.userAgent);
  strings("allow", rule.allow);
  strings("disallow", rule.disallow);
  if (rule.userAgent !== undefined && list(rule.userAgent).length === 0) throw new Error(`${at}.userAgent is empty - leave it out for every crawler`);
  for (const agent of list(rule.userAgent)) {
    if (!USER_AGENT.test(agent)) throw new Error(`${at}.userAgent ${JSON.stringify(agent)} is not a crawler's name - letters, digits, - and _, or *`);
  }
  for (const [name, paths] of [["allow", rule.allow], ["disallow", rule.disallow]] as const) {
    for (const path of list(paths)) {
      if (path !== "" && !path.startsWith("/") && !path.startsWith("*")) throw new Error(`${at}.${name} ${JSON.stringify(path)} must start with / or *`);
      if (/[\s#]/.test(path) || hasControl(path)) throw new Error(`${at}.${name} ${JSON.stringify(path)} has a space, a # or a control character, which end a line of robots.txt or start a comment`);
    }
  }
  if (rule.crawlDelay !== undefined && !(typeof rule.crawlDelay === "number" && Number.isFinite(rule.crawlDelay) && rule.crawlDelay >= 0 && rule.crawlDelay <= 86_400)) {
    throw new Error(`${at}.crawlDelay is a number of seconds, 0 to 86400`);
  }
}

export function checkSitemapUrl(url: unknown, at: string): void {
  if (typeof url !== "string" || /\s/.test(url) || hasControl(url)) throw new Error(`${at} must be an absolute http(s) address with no space`);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${at} ${JSON.stringify(url)} must be an absolute http(s) address`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(`${at} ${JSON.stringify(url)} must be an absolute http(s) address`);
}

export function checkRobotsShape(config: RobotsConfig | Record<string, unknown>): void {
  const c = config as RobotsConfig;
  if (!c || typeof c !== "object") throw new Error("robots.ts: pass { rules, sitemap? }");
  if (c.rules === undefined) throw new Error("robots.ts: rules is required - { userAgent: \"*\", allow: \"/\" } lets every crawler in");
  const rules: readonly RobotsRule[] = Array.isArray(c.rules) ? c.rules : [c.rules as RobotsRule];
  if (rules.length === 0) throw new Error("robots.ts: rules is empty");
  rules.forEach((rule, i) => checkRule(rule, Array.isArray(c.rules) ? `robots.ts: rules[${i}]` : "robots.ts: rules"));
  if (c.sitemap !== undefined && c.sitemap !== false) {
    if (typeof c.sitemap !== "string" && !Array.isArray(c.sitemap)) throw new Error("robots.ts: sitemap is an address, a list of them, or false");
    list(c.sitemap as string | string[]).forEach((url, i) => checkSitemapUrl(url, `robots.ts: sitemap[${i}]`));
  }
  if (c.host !== undefined && (typeof c.host !== "string" || !/^(https?:\/\/)?[A-Za-z0-9.-]+(:[0-9]{1,5})?$/.test(c.host))) {
    throw new Error("robots.ts: host is a host name, example.com or https://example.com");
  }
}

export function defineRobots(config: RobotsConfig): Robots {
  checkRobotsShape(config);
  return { ...config };
}
