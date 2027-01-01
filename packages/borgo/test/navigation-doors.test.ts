import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readNavigation } from "../src/navigation-build";
import { SECRET } from "./fixtures/doors-app";
import { navigationAppFiles } from "./fixtures/navigation-served-app";
import { WHO } from "./fixtures/permission-app";
import { buildApp, canServe, removeApp, startApp, type ServedApp } from "./served-app";

// The door of a navigation by data (docs/design/navigation-format.md, sections 4 and 5), asked through the Go front of an
// app as it is deployed, beside the door it must never be wider than: the same visitor, the same cookies, the same host
// and the same address, once for the document and once for the answer.

const files = navigationAppFiles();
const TYPE = "application/x-borgo-nav; charset=utf-8";

describe.skipIf(!canServe)("a navigation by data is answered as its document is, or not at all", () => {
  let built: Awaited<ReturnType<typeof buildApp>> | null = null;
  let app: ServedApp;
  let id = "";
  const cookies: Record<string, string> = { "": "", member: "user=ada" };

  beforeAll(async () => {
    built = await buildApp(files, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" });
    app = await startApp(built);
    id = readNavigation(`${built.dir}/.borgo`)!.build;
    for (const who of WHO.filter(Boolean)) {
      const res = await fetch(`${app.base}/api/login/${who}`, { method: "POST" });
      cookies[who] = res.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
    }
    // (who holds both: whatever closes a page is open to them)
    cookies.both = `${cookies.ada}; user=ada`;
  }, 300_000);
  afterAll(async () => {
    await app?.stop();
    if (built) await removeApp(built.dir);
  }, 60_000);

  const lines = () => app.read("doors.log").split("\n").filter(Boolean);
  async function ask(path: string, who: string, headers: Record<string, string> = {}, init: RequestInit = {}) {
    const before = lines().length;
    const res = await fetch(app.base + path, { redirect: "manual", signal: AbortSignal.timeout(20_000), ...init, headers: { ...(cookies[who] ? { Cookie: cookies[who]! } : {}), ...headers } });
    const body = await res.text();
    return { status: res.status, headers: res.headers, type: res.headers.get("content-type") ?? "", body, ran: lines().slice(before).sort(), set: res.headers.getSetCookie().filter((line) => !/borgo_csrf/.test(line)) };
  }
  const answerOf = (path: string, build = id) => `${path}${path.includes("?") ? "&" : "?"}__borgo=nav&__borgo_build=${build}`;
  const nav = (path: string, who = "", headers: Record<string, string> = {}, init: RequestInit = {}) => ask(answerOf(path), who, { "X-Borgo-Nav": "1", ...headers }, init);
  const said = (body: string) => body.trimEnd().split("\n").map((line) => JSON.parse(line) as any[]);
  // what an answer comes to: its page, where it sends, or the word it has for a document
  const outcome = (body: string) => {
    const all = said(body);
    const last = all.at(-1)!;
    return last[0] === "go" ? { go: last[2] } : last[0] === "load" ? { load: last[2] } : { page: all[0]![4], end: last[0] };
  };

  // ---- 2. never more than the document gives
  // every address of the app, and spellings of some
  const addresses = [
    ...new Set(
      Object.keys(files)
        .filter((file) => /^pages\/.*\.tsx$/.test(file) && !/_layout|_404|_500|\(@/.test(file))
        .map((file) => file.slice(5, -4).replace(/\/index$/, "").replace(/\[\w+\]/g, "7").replace(/\/\([\w]+\)/g, "") || "/"),
    ),
    "/docs/hidden", "/g/7/", "/g/%37", "/g/7?x=1", "/m", "/m/7?a=b", "/moved/4", "/moved/closed", "/away", "/mw/said", "/mw/none", "/mw/other", "/mw/page", "/nothing/here", "/g/none/such", "/p/none/such",
  ];
  // (whose questions the app's store does not answer)
  const undecided = ["eve", "mal"];
  const strings = (value: unknown, into: Set<string>) => {
    if (typeof value === "string") into.add(value);
    else if (Array.isArray(value)) for (const one of value) strings(one, into);
    else if (value && typeof value === "object") for (const [, one] of Object.entries(value)) strings(one, into);
    return into;
  };
  const plain = (html: string) => html.replace(/&(amp|lt|gt|quot|#x27);/g, (all, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'" })[name as string] ?? all);

  for (const who of ["", "member", "ada", "both", "bob", "eve", "mal"]) {
    test(`${addresses.length} addresses, asked by ${who || "nobody"}: what refuses the document refuses the answer`, async () => {
      const wrong: string[] = [];
      let pages = 0;
      for (const path of addresses) {
        const document = await ask(path, who);
        const answer = await nav(path, who);
        const no = (what: string) => wrong.push(`${path}: ${what} (document ${document.status}, answer ${answer.status} ${answer.body.slice(0, 200)})`);
        // what stands behind the door ran for the one if it ran for the other
        const ran = (lines: string[]) => [...new Set(lines.filter((line) => line !== "e500"))].join();
        const drawn = document.status === 200 && document.type.startsWith("text/html");
        // api/middleware.go's own words, before either of borgo's processes was asked: they are what they are
        if (answer.type !== TYPE) {
          const moved = answer.status === 308 && document.status === 308;
          if (!moved && !(/^\/(w|moved\/closed)/.test(path) && answer.status === 403 && answer.body === document.body)) no("no answer in the format");
          if (answer.ran.length) no("something ran");
          continue;
        }
        const came = outcome(answer.body);
        // A question nobody answers is an error before the headers and a no after them, and these two pages ask while they are
        // drawn: each of the two answers has its own of the two refusals, and there is no third
        if (undecided.includes(who) && /^\/(held|stream)$/.test(path) && answer.status !== document.status) {
          const refusal = (it: typeof answer) => !it.body.includes(SECRET) && !it.ran.some((line) => line !== "e500" && !line.startsWith("decide")) && (it.status === 503 || (it.status === 200 && it.body.includes("not for you")));
          if (!refusal(document) || !refusal(answer) || ("load" in came && came.load !== "error")) no("not refused");
          continue;
        }
        if (!drawn) {
          if ("page" in came && document.status !== 404) no("a page, where the document is none");
          if (document.status >= 400 && answer.status !== document.status) no("another status");
          if (document.status >= 300 && document.status < 400) {
            const to = document.headers.get("location")!;
            const at = /^[a-z]+:/i.test(to) ? to : new URL(to, app.base + path).href.slice(app.base.length);
            if (JSON.stringify(came) !== JSON.stringify(/ |^javascript/.test(at) ? { load: "error" } : { go: at })) no(`not sent to ${at}`);
          }
          // (told: nothing. No file of templates, no component, no file of the app, no word of the app's)
          if (!("page" in came) && /"tpl"|"t":|b-|\.tsx|\.js/.test(answer.body)) no("a name is told");
        } else if ("load" in came) {
          if (!["hydrate", "entry", "error"].includes(came.load as string) || (came.load === "error" && !path.endsWith("/csv"))) no("a document, for no reason");
          if (/"tpl"|"t":|b-|\.tsx|\.js/.test(answer.body)) no("a name is told");
        } else if ("page" in came) {
          pages++;
          if (answer.status !== document.status) no("another status");
          if (ran(answer.ran) !== ran(document.ran)) no(`ran ${ran(answer.ran)} and not ${ran(document.ran)}`);
          // every text, attribute and prop of it stands in the document
          const text = plain(document.body);
          for (const line of said(answer.body)) if (line[0] === "n" || line[0] === "w") for (const one of strings(line.slice(2), new Set())) if (one.includes(SECRET) && !text.includes(one)) no(`says ${one}`);
        } else no("sent elsewhere, and the document is not");
        if (answer.body.includes(SECRET) && !document.body.includes(SECRET)) no("a word that is guarded");
        if ([...answer.headers].some(([, value]) => value.includes(SECRET))) no("a word that is guarded, in a header");
        // nothing ran for the answer that did not for the document
        // (where both are refused for want of an answer, how many questions had been asked by then is a matter of time)
        const refused = undecided.includes(who) && document.status === 503 && answer.status === 503;
        for (const line of answer.ran) if (!document.ran.includes(line) && !(refused && line.startsWith("decide "))) no(`${line} ran`);
        if (answer.set.join() !== document.set.join()) no("another cookie");
        // nobody else's, whatever the app said of its pages
        const caches = [...answer.headers.keys()].filter((name) => /cdn-cache|surrogate|expires|etag|last-modified|x-borgo-(?:private|page|nav)/.test(name));
        if (answer.headers.get("cache-control") !== "private, no-store" || caches.length) no(`a cache may keep it: ${answer.headers.get("cache-control")} ${caches}`);
        if (answer.headers.get("cross-origin-resource-policy") !== "same-origin" || answer.headers.get("x-content-type-options") !== "nosniff" || answer.headers.get("x-borgo") !== "nav") no("a header of the format is missing");
      }
      if (wrong[0]) throw new Error(`${wrong.length} of ${addresses.length} addresses are answered otherwise:\n${wrong.join("\n")}`);
      // (the table is not one of refusals alone)
      expect(pages).toBeGreaterThan(20);
      if (who === "both") expect(pages).toBeGreaterThan(40);
    }, 100_000);
  }

  test("a question about a permission that nobody answers is a 503, in a component and under a Suspense too", async () => {
    for (const path of ["/server", "/held", "/p/7", "/client"]) {
      const answer = await nav(path, "eve");
      expect([path, answer.status, outcome(answer.body), answer.headers.get("retry-after")]).toEqual([path, 503, { load: "error" }, "1"]);
    }
  });

  // ---- 1. the request
  test("without the header, from another site or by another method nothing runs and nothing is told", async () => {
    const refused = async (what: string, status: number, headers: Record<string, string>, init: RequestInit = {}) => {
      const answer = await ask(answerOf("/k/one"), "both", headers, init);
      expect([what, answer.status, answer.type, answer.ran, answer.headers.get("cache-control"), answer.headers.get("access-control-allow-origin")]).toEqual([what, status, "text/plain; charset=utf-8", [], "no-store", null]);
      expect([what, /borgo",|kept|\.tsx/.test(answer.body)]).toEqual([what, false]);
    };
    // (kept by the front, for whoever may ask: the refusal comes before the copy)
    expect((await nav("/k/one")).status).toBe(200);
    expect((await nav("/k/one")).headers.get("x-borgo-cache")).toBe("hit");
    await refused("opened", 400, {});
    await refused("opened by a browser", 400, { "Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" });
    await refused("another value", 400, { "X-Borgo-Nav": "0" });
    for (const site of ["cross-site", "same-site", "none"]) await refused(site, 400, { "X-Borgo-Nav": "1", "Sec-Fetch-Site": site });
    for (const method of ["POST", "PUT", "DELETE"]) await refused(method, 405, { "X-Borgo-Nav": "1" }, { method });
    expect((await nav("/k/one", "", { "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
    // what a browser asks first, for a page of another site that writes the header
    const before = await ask(answerOf("/open/1"), "", { Origin: "https://evil.test", "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-borgo-nav" }, { method: "OPTIONS" });
    expect([[...before.headers.keys()].filter((name) => name.startsWith("access-control")), before.status >= 400]).toEqual([[], true]);
    // written otherwise it is the same request, and the first of two counts
    expect((await ask(`/open/1?%5F_borgo=n%61v&__borgo_build=${id}`, "")).status).toBe(400);
    expect((await ask(`/open/1?__borgo=x&__borgo=nav`, "")).type).toStartWith("text/html");
  });

  test("a HEAD is the answer without its lines", async () => {
    const head = await nav("/open/1", "", {}, { method: "HEAD" });
    expect([head.status, head.type, head.body, head.headers.get("x-borgo")]).toEqual([200, TYPE, "", "nav"]);
  });

  test("another build is told so before anything is loaded, whoever asks", async () => {
    for (const build of ["", "0123456789abcdef", id.toUpperCase(), `${id}0`, "%22]"]) {
      for (const path of ["/loader", "/s/throws", "/k/one", "/nothing"]) {
        const answer = await ask(answerOf(path, build), "ada", { "X-Borgo-Nav": "1" });
        expect([path, build, outcome(answer.body), answer.ran, said(answer.body)[0]!.slice(3)]).toEqual([path, build, { load: "build" }, [], [id, "", {}]]);
      }
    }
    expect((await ask("/open/1?__borgo=nav", "", { "X-Borgo-Nav": "1" })).body).toContain('"load"');
  });

  test("a page hydrated as a whole, and one with a client entry, are said to be their documents'", async () => {
    for (const [path, word] of [["/hydrated", "hydrate"], ["/entry", "entry"]] as const) {
      const answer = await ask(answerOf(path), "", { "X-Borgo-Nav": "1" });
      expect([path, answer.status, outcome(answer.body), answer.ran]).toEqual([path, 200, { load: word }, []]);
    }
  });

  test("a loader and middleware.ts are told of the page's own address, written as the visitor wrote it", async () => {
    for (const query of ["", "?b=2&a=%20x+y&a=&__borgo_x=1", "?x"]) {
      const answer = await ask(`/s/address${query}${query ? "&" : "?"}%5F_borgo=nav&__borgo_build=${id}&__borgo_i18n=v&__borgo_from=%2Fopen`, "", { "X-Borgo-Nav": "1" });
      expect(said(answer.body).at(-2)![2][3].at(-1).at(-1)).toBe(`/s/address${query}`);
    }
    const sent = await ask(`/mw/back?a=1&__borgo=nav&__borgo_build=${id}`, "", { "X-Borgo-Nav": "1" });
    expect(outcome(sent.body)).toEqual({ go: "/login?from=/mw/back?a=1" });
  });

  test("the document says the build it is of, and the file that reads an answer", async () => {
    const { client } = readNavigation(`${built!.dir}/.borgo`)!;
    expect((await ask("/live", "")).body).toMatch(new RegExp(`__BORGO_NAV__=\\["${id}","${client}","client-\\w+\\.js",0,"b-runtime-\\w+\\.js"\\]`));
    // (a page with nothing hydrated asks for none: it stays without JavaScript)
    expect((await ask("/open/1", "")).body).not.toContain("__BORGO_NAV__");
  });

  test("a page comes with its set of templates, unless the tab says it has it; a copy that is kept always has it", async () => {
    const first = await nav("/live");
    const [, , , , , { tpl, t, code }] = said(first.body)[0]!;
    expect(Object.keys(t).length).toBeGreaterThan(0);
    // (the file of its components is told before the first line is read)
    expect(first.headers.get("x-borgo-code")).toBe(code[0][1]);
    for (const [held, comes] of [[tpl, false], [`0123456789ab, ${tpl}`, false], ["0123456789ab", true], ["", true], [tpl.slice(1), true]] as const)
      expect([held, "t" in said((await nav("/live", "", { "X-Borgo-Tpl": held })).body)[0]![5]]).toEqual([held, comes]);
    const kept = said((await nav("/k/one")).body)[0]![5];
    const again = await nav("/k/one", "", { "X-Borgo-Tpl": kept.tpl });
    expect(said(again.body)[0]![5]).toEqual(kept);
    expect(kept.t).toBeTruthy();
    expect((await nav("/open/1")).headers.get("x-borgo-code")).toBeNull();
  });

  test("the page's ErrorBoundary, its head, its policy and its transitions are in the answer", async () => {
    const [first] = said((await nav("/head")).body);
    expect(first![5]).toEqual({
      tpl: expect.stringMatching(/^[0-9a-f]{12}$/), t: expect.any(Object), csp: "img-src https://img.test", vt: true,
      head: { title: "A </title> of it", lang: "it", meta: [{ name: "description", content: '"quoted" <b>' }, { name: "ok", content: "1" }], links: [{ rel: "canonical", href: "/head" }], ld: ['{"@type":"Thing","name":"\\u003c/script\\u003e"}'] },
    });
    // (a component of the page's table, by its number; a page that exports none says null)
    const bounded = said((await nav("/bounded")).body);
    const segment = bounded.find((line) => line[0] === "n")![2];
    const [, file, name] = bounded[0]![5].code.find((one: unknown[]) => one[0] === segment[4]);
    expect(segment.slice(0, 3)).toEqual(["g", "bounded.tsx", "/bounded"]);
    // (and it is not the other component of the same page)
    expect([typeof segment[4], bounded[0]![5].code.map((one: unknown[]) => one[0]).sort(), app.read(`public/assets/${file}`).length > 0, name]).toEqual(["number", [0, 1], true, expect.any(String)]);
    expect(JSON.stringify(segment[3])).toContain(`["c",${1 - segment[4]},`);
    for (const path of ["/unbounded", "/live", "/open/1"]) expect([path, said((await nav(path)).body).find((line) => line[0] === "n")![2][4]]).toEqual([path, null]);
    // and a layout by its file, with the parameters its own path reads
    expect(said((await nav("/g/7", "both")).body).at(-2)![2].slice(0, 3)).toEqual(["g", "g/_layout.tsx", ""]);
  });

  // ---- 5. the token of a form
  test("the token of a form is in no answer, and none is given out", async () => {
    const token = "0123456789abcdef0123456789abcdef";
    for (const cookie of [undefined, `borgo_csrf=${token}`]) {
      const answer = await ask(answerOf("/form"), "", { "X-Borgo-Nav": "1", ...(cookie ? { Cookie: cookie } : {}) });
      expect([answer.status, answer.body.includes(token), answer.headers.getSetCookie()]).toEqual([200, false, []]);
      expect(answer.body).toContain('["h","input",{"type":"hidden","name":"__borgo_csrf"}]');
    }
    expect((await ask("/form", "", { Cookie: `borgo_csrf=${token}` })).body).toContain("__borgo_csrf");
  });

  // ---- 4. caches
  const n = (body: string) => /[0-9a-f]{8}-[0-9a-f-]{27}/.exec(body)?.[0];
  test("a kept page has a copy of its document and one of its answer, and neither is given for the other", async () => {
    const path = "/k/one?q=both";
    const [document, answer] = [await ask(path, ""), await nav(path)];
    expect([document.type, document.headers.get("x-borgo-cache"), answer.type, answer.headers.get("x-borgo-cache")]).toEqual(["text/html; charset=utf-8", "miss", TYPE, "miss"]);
    for (let i = 0; i < 2; i++) {
      const [again, more] = [await ask(path, ""), await nav(path)];
      expect([again.type, again.headers.get("x-borgo-cache"), n(again.body) === n(document.body)]).toEqual(["text/html; charset=utf-8", "hit", true]);
      expect([more.type, more.headers.get("x-borgo-cache"), n(more.body) === n(answer.body), more.body === answer.body]).toEqual([TYPE, "hit", true, true]);
    }
    // a page that names what it reads of the query: what a navigation adds is not it, and is not told to the page
    const kept = await nav("/k/query?q=1&other=2");
    const same = await nav("/k/query?other=3&q=1");
    expect([same.headers.get("x-borgo-cache"), same.body]).toEqual(["hit", kept.body]);
    expect((await ask("/k/query?q=1", "")).type).toStartWith("text/html");
    // the build a tab says is not a way to have a copy made for each
    const junk = await ask(answerOf("/k/query?q=1", "ffffffffffffffff"), "", { "X-Borgo-Nav": "1" });
    expect([outcome(junk.body), junk.headers.get("x-borgo-cache")]).toEqual([{ load: "build" }, "bypass"]);
  });

  test("what is not kept as a document is not kept as an answer", async () => {
    for (const [path, who] of [["/k/form", ""], ["/kept", "ada"], ["/kept", "bob"], ["/kept-loader", "ada"], ["/kept-viaapi", "ada"]] as const) {
      const states = [];
      for (let i = 0; i < 2; i++) for (const one of [await ask(path, who), await nav(path, who)]) states.push(one.headers.get("x-borgo-cache"));
      expect([path, who, states]).toEqual([path, who, Array(4).fill("bypass")]);
    }
    // shown once to who may see it, and then asked for by who may not
    expect((await nav("/kept", "ada")).body).toContain(SECRET);
    for (const who of ["", "bob"]) expect((await nav("/kept", who)).body).not.toContain(SECRET);
  });

  // ---- 9. a visitor who goes away, a part that fails late, many at once
  test("a visitor who goes away stops the render", async () => {
    const gone = new AbortController();
    const before = lines().length;
    const res = await fetch(app.base + answerOf("/s/slow"), { headers: { "X-Borgo-Nav": "1" }, signal: gone.signal });
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('["n",');
    gone.abort();
    await reader.read().catch(() => {});
    await Bun.sleep(3_200);
    expect(lines().slice(before)).not.toContain("slow.last");
    const whole = await nav("/s/slow");
    expect([whole.ran, said(whole.body).map((line) => line[0]).filter((kind) => kind !== "d")]).toEqual([["slow.first", "slow.last"], ["borgo", "n", "w", "w", "z"]]);
  });

  test("a path of the server's disk is taken out of an answer as it is of a document, in a late part too", async () => {
    const name = app.dir.split(/[\\/]/).at(-1)!;
    for (const path of ["/s/where", "/s/where-late"]) {
      const [document, answer] = [await ask(path, ""), await nav(path)];
      expect([path, answer.status, answer.body.includes("x"), document.body.includes("redacted"), document.body.includes(name), answer.body.includes(name)]).toEqual([path, 200, true, true, false, false]);
    }
    expect(said((await nav("/s/where-late")).body).map((line) => line[0]).filter((kind) => kind !== "d")).toEqual(["borgo", "n", "w", "z"]);
  });

  test("a part that fails after the page line says so in the format, and the log says why", async () => {
    const answer = await nav("/s/part");
    expect([answer.status, said(answer.body).map((line) => line[0]).filter((kind) => kind !== "d")]).toEqual([200, ["borgo", "n", "x", "z"]]);
    expect(answer.body).not.toContain(SECRET);
    expect(app.said()).toContain(`${SECRET} of a part`);
  });
});

describe.skipIf(!canServe)("without BORGO_NAVIGATION the address is a document's", () => {
  test("in a process that is not asked to, of a build with it and of one without", async () => {
    const some = Object.fromEntries(Object.entries(files).filter(([file]) => !/^pages\/(g|t|l|m|w|p|s|cdn|as|jar|docs|slotted|pub)\//.test(file)));
    const built = await buildApp(some, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" });
    try {
      // (a start follows the record of its build: this one's says that it has no navigation)
      const { recordText } = await import("../src/ssr-string/switches");
      const words = JSON.parse(readFileSync(join(built.dir, ".borgo/engine.json"), "utf8"));
      writeFileSync(join(built.dir, ".borgo/engine.json"), recordText({ ...words, BORGO_NAVIGATION: "" })!);
      const app = await startApp(built, { BORGO_NAVIGATION: undefined });
      try {
        const get = async (path: string, headers: Record<string, string> = {}) => {
          const res = await fetch(app.base + path, { headers });
          return { status: res.status, type: res.headers.get("content-type"), names: [...res.headers.keys()].filter((name) => name !== "x-borgo-cache").sort(), body: alike(await res.text()) };
        };
        // (what is another in every document: the token of its marks and the nonce of its scripts)
        const alike = (html: string) => {
          const token = /<!--~p\d+\.(\w+)-->/.exec(html)?.[1];
          return (token ? html.replaceAll(token, "TOKEN") : html).replace(/nonce="\w+"/g, "nonce");
        };
        for (const path of ["/live", "/open/3", "/head", "/nothing"]) {
          const document = await get(path);
          expect([path, document.body.includes("__BORGO_NAV__")]).toEqual([path, false]);
          expect(await get(`${path}?__borgo=nav&__borgo_build=1`, { "X-Borgo-Nav": "1" })).toEqual(document);
          expect(await get(`${path}?__borgo=nav`)).toEqual(document);
        }
      } finally {
        await app.stop();
      }
    } finally {
      await removeApp(built.dir);
    }
  }, 300_000);
});
