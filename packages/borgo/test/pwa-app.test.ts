import { describe, expect, test } from "bun:test";
import { definePwa, installWayOf, openLink, pwaScript, type PwaConfig } from "../src/pwa-app";

const base: PwaConfig = { name: "Notes", icons: ["/icon-512.png"], themeColor: "#c06b45", background: "#f7f0e3" };

describe("definePwa", () => {
  test("gives back what it was given, once it is right", () => {
    const pwa: PwaConfig = {
      ...base,
      start: "/app",
      themeColor: { light: "#ffffff", dark: "#000" },
      shortcuts: [{ name: "New", url: "/notes/new?from=icon", icon: "/new.png" }],
      share: "/share",
      desk: { titleBar: true, launch: "navigate-new", protocols: { "web+notes": "/open" } },
      phone: { orientation: "portrait", icon: "/touch.png", statusBar: "black-translucent", splash: "/logo.svg" },
      manifest: { screenshots: [] },
    };
    expect(definePwa(pwa)).toBe(pwa);
  });

  const wrong: [string, unknown, string][] = [
    ["no name", { ...base, name: undefined }, "name is required"],
    ["an option that is none", { ...base, themecolor: "#fff" }, 'unknown option "themecolor"'],
    ["an option of desk under phone", { ...base, phone: { titleBar: true } }, "phone: unknown option"],
    ["no icon", { ...base, icons: [] }, "icons is a list"],
    ["an icon that climbs out of public/", { ...base, icons: ["/../secret.png"] }, "icons[0]"],
    ["an icon of another kind", { ...base, icons: ["/icon.jpg"] }, "icons[0]"],
    ["a colour a tag could be broken with", { ...base, themeColor: 'red"><script>' }, "themeColor"],
    ["one scheme of two", { ...base, themeColor: { light: "#fff" } }, "themeColor.dark"],
    ["a start on another site", { ...base, start: "https://evil.example/" }, "start is an address of this site"],
    ["a start that is another host to a browser", { ...base, start: "/\\evil.example" }, "start is an address"],
    ["a shortcut to //host", { ...base, shortcuts: [{ name: "x", url: "//evil.example" }] }, "shortcuts[0].url"],
    ["a scheme no site may take", { ...base, desk: { protocols: { notes: "/open" } } }, "web+"],
    ["a member borgo writes", { ...base, manifest: { start_url: "/x" } }, "say it with start"],
    ["an svg for an iphone", { ...base, phone: { icon: "/touch.svg" } }, "phone.icon is a PNG"],
  ];
  for (const [what, config, says] of wrong) {
    test(`refuses ${what}`, () => expect(() => definePwa(config as PwaConfig)).toThrow(says));
  }
});

describe("openLink", () => {
  const allow = ["/", "/app", "/w/[slug]", "/w/[slug]/c/[id]", "/docs/[...path]"];
  const open = (link: string | null | undefined, hosts?: string[]) => openLink(link, { allow, hosts });

  test("reads a link of the app's own to a path of an allowed route", () => {
    expect(open("web+notes:/w/acme/c/12")).toBe("/w/acme/c/12");
    expect(open("WEB+notes:/w/acme/c/12#m-345")).toBe("/w/acme/c/12#m-345");
    // written without the slash, with one too many at the end, and with nothing
    expect(open("web+notes:w/acme")).toBe("/w/acme");
    expect(open("web+notes:/w/acme/")).toBe("/w/acme");
    expect(open("web+notes:")).toBe("/");
    expect(open("/app")).toBe("/app");
    expect(open("web+notes:/docs/a/b/c")).toBe("/docs/a/b/c");
    expect(open("web+notes:/w/caff%C3%A8")).toBe("/w/caff%C3%A8");
    // the query is nobody's word for anything here
    expect(open("web+notes:/app?next=//evil.example")).toBe("/app");
  });

  test("a host is this app's only when hosts names it", () => {
    expect(open("web+notes://notes.example/w/acme")).toBeNull();
    expect(open("web+notes://Notes.example/w/acme", ["notes.example"])).toBe("/w/acme");
    expect(open("web+notes://notes.example", ["notes.example"])).toBe("/");
    expect(open("web+notes://notes.example.evil.example/app", ["notes.example"])).toBeNull();
    expect(open("web+notes://notes.example:8443/app", ["notes.example"])).toBeNull();
    // the same address without the scheme is a link to a site, not to a place here
    expect(open("//notes.example/app", ["notes.example"])).toBeNull();
  });

  const hosts = ["notes.example"];
  const refused: [string, string | null | undefined][] = [
    ["nothing", null], ["undefined", undefined], ["an empty link", ""],
    ["another host", "//evil.example"], ["another host after the scheme", "web+notes://evil.example/app"],
    ["a third slash", "web+notes:///evil.example"], ["a host behind this one", "web+notes://notes.example//evil.example"],
    ["a backslash host", "/\\evil.example"], ["a backslash after the scheme", "web+notes:/\\evil.example"], ["a backslash in the path", "web+notes:/w\\acme"],
    ["an encoded backslash", "web+notes:/w/%5cevil"], ["an encoded slash", "web+notes:/w/a%2fb"], ["an encoded slash at the front", "web+notes:/%2fevil.example"],
    ["a slash encoded twice", "web+notes:/w/a%252fb"], ["a dot segment", "web+notes:/w/../app"], ["an encoded dot segment", "web+notes:/w/%2e%2e"],
    ["dots that uncover a host", "web+notes:/.//evil.example"], ["an empty segment", "web+notes:/w//acme"],
    ["a tab a browser would drop", "/\t/evil.example"], ["a new line", "web+notes:/app\n"], ["an encoded new line", "web+notes:/w/a%0d%0aSet-Cookie:x"], ["a null", "web+notes:/w/a%00"],
    ["a space in front", " //evil.example"], ["a letter that is not ascii", "web+notes:/w/caffè"], ["half an escape", "web+notes:/w/%E0%A4"],
    ["a scheme in the fragment", "web+notes:/app#javascript:alert(1)"], ["an address in the fragment", "web+notes:/app#//evil.example"], ["markup in the fragment", "web+notes:/app#<img>"],
    ["a user", "web+notes://notes.example@evil.example/app"], ["a user and a password", "web+notes://a:b@notes.example/app"],
    ["another scheme", "https://notes.example/app"], ["javascript", "javascript:alert(1)"], ["the scheme twice", "web+notes:web+notes://evil.example"], ["data", "data:text/html,x"],
    ["a page allow does not name", "web+notes:/api/logout"], ["a page under one it names", "web+notes:/app/secret"], ["a page above one it names", "web+notes:/w"], ["a list with nothing in it", "web+notes:/docs"],
    ["an overlong link", "web+notes:/w/" + "a".repeat(2048)],
  ];
  for (const [what, link] of refused) test(`refuses ${what}`, () => expect(open(link, hosts)).toBeNull());

  // whatever is thrown at it, what comes out is a path of this origin and of a listed route
  test("never gives an address of another origin", () => {
    const bits = ["/", "//", "\\", "web+x:", "web+x://", "notes.example", "evil.example", "@", ":", "%2f", "%5c", "%2e", "..", ".", "#", "?", "\t", "w", "acme", "app", "%", "%25", "javascript:", "docs"];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    let opened = 0;
    for (let i = 0; i < 60_000; i++) {
      let link = "";
      for (let n = 1 + (next() >> 8) % 7; n > 0; n--) link += bits[(next() >> 8) % bits.length];
      const out = open(link, hosts);
      if (out === null) continue;
      opened++;
      const url = new URL(out, "https://notes.example");
      if (url.origin !== "https://notes.example" || url.pathname + url.hash !== out || !/^\/($|app$|app#|#|w\/|docs\/)/.test(out)) throw new Error(`${JSON.stringify(link)} opened ${out}`);
    }
    expect(opened).toBeGreaterThan(100);
  });
});

describe("the way this browser installs an app", () => {
  const ua = {
    chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
    chromeMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
    safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15",
    safari16: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15",
    iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1",
    iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1",
    insideAnApp: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    firefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0",
  };
  const way = (userAgent: string, more = {}, offered = false, installed = false) => installWayOf({ userAgent, ...more }, offered, installed);
  test("is what it offered, its own menu, or none", () => {
    expect(way(ua.chrome)).toBe("none");
    expect(way(ua.chrome, {}, true)).toBe("prompt");
    expect(way(ua.chrome, {}, true, true)).toBe("installed");
    expect(way(ua.chromeMac)).toBe("none");
    expect(way(ua.safari)).toBe("mac");
    expect(way(ua.safari16)).toBe("none");
    expect(way(ua.iphone)).toBe("ios");
    expect(way(ua.iphoneChrome)).toBe("ios");
    expect(way(ua.insideAnApp)).toBe("none");
    // an iPad asks for the desk's pages and calls itself a Mac
    expect(way(ua.safari, { platform: "MacIntel", maxTouchPoints: 5 })).toBe("ios");
    expect(way(ua.firefox)).toBe("none");
  });
});

// the head script against a window of its own: what no test browser has, a
// launchQueue and an offer to install
describe("the head script", () => {
  const boot = (nav: { type?: string; redirectCount?: number } = {}, readyState = "loading") => {
    const heard: string[] = [];
    let consume: (params: { targetURL?: string }) => void = () => {};
    const listeners: Record<string, (event: unknown) => void> = {};
    const w = {
      addEventListener: (name: string, f: (event: unknown) => void) => (listeners[name] = f),
      dispatchEvent: (event: Event) => heard.push(event.type),
      launchQueue: { setConsumer: (f: typeof consume) => (consume = f) },
    } as Record<string, any>;
    const d = { readyState };
    const location = { href: "https://notes.example/app", origin: "https://notes.example", assign: (u: URL) => heard.push(`assign ${u}`) };
    const performance = { getEntriesByType: () => [{ type: "navigate", redirectCount: 0, ...nav }] };
    const run = (userAgent = "Windows") => new Function("window", "document", "location", "performance", "navigator", pwaScript(null))(w, d, location, performance, { userAgent });
    return { w, d, heard, run, launch: (targetURL?: string) => consume({ targetURL }), fire: (name: string, event = {}) => listeners[name]!(event) };
  };

  test("takes a launch to its page, through the page's own navigation where it listens", () => {
    const page = boot();
    page.run();
    page.d.readyState = "complete";
    page.launch("https://notes.example/open?link=x");
    expect(page.heard).toEqual(["assign https://notes.example/open?link=x"]);
    const went: string[] = [];
    page.w.__BORGO_PWA__.go = (url: URL) => went.push(url.pathname);
    page.launch("https://notes.example/notes/new");
    expect(went).toEqual(["/notes/new"]);
    // where it is already, nothing, and another origin
    page.launch("https://notes.example/app");
    page.launch(undefined);
    page.launch("https://evil.example/app");
    expect(went).toHaveLength(1);
    expect(page.heard).toHaveLength(1);
  });

  test("does not take a document again to the address that opened it", () => {
    for (const nav of [{ redirectCount: 1 }, { type: "reload" }]) {
      const page = boot(nav);
      page.run();
      page.launch("https://notes.example/open?link=x");
      expect(page.heard).toEqual([]);
      // the next is a launch like any other, however early
      page.launch("https://notes.example/open?link=y");
      expect(page.heard).toEqual(["assign https://notes.example/open?link=y"]);
    }
  });

  test("keeps the offer to install, and leaves a phone's own bar", () => {
    for (const [agent, prevented] of [["Windows NT 10.0", 1], ["Android 16 Mobile", 0]] as const) {
      const page = boot();
      page.run(agent);
      let stopped = 0;
      const offer = { preventDefault: () => stopped++ };
      page.fire("beforeinstallprompt", offer);
      expect(page.w.__BORGO_PWA__.offer).toBe(offer);
      expect(stopped).toBe(prevented);
      page.fire("appinstalled");
      expect(page.w.__BORGO_PWA__).toMatchObject({ offer: null, done: 1 });
      expect(page.heard).toEqual(["borgo:install", "borgo:install"]);
    }
  });

  test("cannot end the element it is written in", () => {
    expect(pwaScript({ light: "#fff", dark: "#000" })).not.toMatch(/<\/|<!--/);
  });
});
