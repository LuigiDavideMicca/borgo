// `borgo font add --url`: one font fetched once, by the developer, from an
// address that is still not trusted - what it may name, where it may lead,
// what it may answer - and pinned by its sha256 for every build after.
// Every server here is on 127.0.0.1; no test asks a host of the network.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fontAddUrl, fontRemove, parseFontArgv, type AddOptions } from "../src/font-cli";
import { decodeFont, encodeSfnt } from "../src/font-sfnt";
import { addressRefusal, fetchFontUrl, fontUrlRefusal, MAX_URL_REDIRECTS, printableUrl } from "../src/font-url";
import { planFonts, readFontLock, readFonts, sha256Hex } from "../src/fonts-build";

const FIXTURES = join(import.meta.dir, "fixtures/fonts");
const WOFF2 = new Uint8Array(readFileSync(join(FIXTURES, "inter-latin-400-normal.woff2")));
const BOLD = new Uint8Array(readFileSync(join(FIXTURES, "inter-latin-700-normal.woff2")));
const TTF = encodeSfnt(decodeFont(new Uint8Array(readFileSync(join(FIXTURES, "inter-latin-400-normal.woff")))));
// inside an app of the repository, so the fonts.ts of a scratch app finds borgo-framework
const APP_HOST = join(import.meta.dir, "../../../examples/tasks");

let server: ReturnType<typeof Bun.serve>;
let base: string;
const asked: string[] = [];

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      asked.push(url.pathname);
      const to = (location: string) => new Response(null, { status: 302, headers: { location } });
      switch (url.pathname) {
        case "/inter.woff2":
        case "/fonts/Inter%20Regular.v4.woff2":
          return new Response(WOFF2, { headers: { "content-type": "font/woff2" } });
        case "/bold.woff2":
          return new Response(BOLD);
        case "/lies.woff2":
          return new Response(new Uint8Array(TTF), { headers: { "content-type": "font/woff2" } });
        case "/page.woff2":
          return new Response("<!doctype html><title>Sign in</title>", { headers: { "content-type": "font/woff2" } });
        case "/sheet.css":
          return new Response("@font-face{font-family:Inter;src:url(inter.woff2)}");
        case "/cut.woff2":
          return new Response(WOFF2.slice(0, 5000));
        case "/tail.woff2":
          return new Response(new Uint8Array([...WOFF2, ...new TextEncoder().encode("SECRET=1")]));
        case "/big-stream":
          return new Response(
            new ReadableStream({
              pull(controller) {
                controller.enqueue(new Uint8Array(1024 * 1024));
              },
            }),
          );
        case "/missing":
          return new Response("no", { status: 404 });
        case "/hop1":
          return to("/hop2");
        case "/hop2":
          return to("/hop3");
        case "/hop3":
          return to("/inter.woff2");
        case "/hop0":
          return to("/hop1");
        case "/loop":
          return to("/loop");
        case "/to-metadata":
          return to("http://169.254.169.254/latest/meta-data/iam/security-credentials/");
        case "/to-private":
          return to("https://10.0.0.7/font.woff2");
        case "/to-file":
          return to("file:///etc/passwd");
        case "/to-http":
          return to("http://fonts.example.test/a.woff2");
        case "/to-credentials":
          return to(`http://user:secret@127.0.0.1:${server.port}/inter.woff2`);
        case "/nowhere":
          return new Response(null, { status: 302 });
      }
      return new Response("no", { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

const scratchApp = (): string => {
  const dir = mkdtempSync(join(APP_HOST, "borgo-font-url-"));
  writeFileSync(join(dir, "index.html"), "<html><head></head><body></body></html>");
  writeFileSync(join(dir, "package.json"), "{}");
  return dir;
};
const options = (over: Partial<AddOptions>): AddOptions => ({ family: "Inter", preload: false, force: false, dir: "fonts", allowLoopback: true, ...over });

describe("the address", () => {
  test.each([
    ["http://fonts.example.com/a.woff2", /plain http/],
    ["https://user:pw@fonts.example.com/a.woff2", /a name or a password/],
    ["https://user@fonts.example.com/a.woff2", /a name or a password/],
    ["ftp://fonts.example.com/a.woff2", /is ftp:/],
    ["file:///etc/passwd", /is file:/],
    ["data:font/woff2;base64,AAAA", /is data:/],
    ["//fonts.example.com/a.woff2", /is not an address/],
    ["fonts/a.woff2", /is not an address/],
    // loopback over http is for a server of the developer's, and asked for
    ["http://127.0.0.1:8080/a.woff2", /plain http/],
    ["http://localhost/a.woff2", /plain http/],
  ])("%s is refused before anything is asked", (url, why) => {
    expect(fontUrlRefusal(url)).toMatch(why);
  });

  test("with --allow-loopback, http is taken for this machine and for no other host", () => {
    expect(fontUrlRefusal("http://127.0.0.1:8080/a.woff2", true)).toBeNull();
    expect(fontUrlRefusal("http://localhost:8080/a.woff2", true)).toBeNull();
    expect(fontUrlRefusal("http://[::1]:8080/a.woff2", true)).toBeNull();
    expect(fontUrlRefusal("http://fonts.example.com/a.woff2", true)).toMatch(/plain http/);
    expect(fontUrlRefusal("http://127.0.0.1.example.com/a.woff2", true)).toMatch(/plain http/);
    expect(fontUrlRefusal("http://10.0.0.1/a.woff2", true)).toMatch(/plain http/);
    expect(fontUrlRefusal("https://fonts.example.com/a.woff2")).toBeNull();
  });

  test.each([
    "127.0.0.1", "127.8.9.1", "0.0.0.0", "10.1.2.3", "100.64.0.1", "100.127.255.254", "169.254.169.254", "172.16.0.1", "172.31.255.255",
    "192.168.1.1", "192.0.0.8", "192.0.2.1", "198.18.0.1", "198.51.100.7", "203.0.113.9", "224.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::127.0.0.1", "64:ff9b::a00:1", "2002:a00:1::1",
    "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%eth0", "fec0::1", "ff02::1", "2001:db8::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "0:0:0:0:0:0:0:1",
  ])("%s is not an address a font is fetched from", (ip) => {
    expect(addressRefusal(ip)).toBeString();
  });

  test.each(["93.184.216.34", "8.8.8.8", "172.15.0.1", "172.32.0.1", "100.63.0.1", "100.128.0.1", "2606:2800:220:1:248:1893:25c8:1946", "::ffff:8.8.8.8", "2001:4860:4860::8888"])(
    "%s is a public address",
    (ip) => {
      expect(addressRefusal(ip)).toBeNull();
    },
  );

  test("--allow-loopback lets this machine through, and nothing else that is private", () => {
    expect(addressRefusal("127.0.0.1", true)).toBeNull();
    expect(addressRefusal("::1", true)).toBeNull();
    expect(addressRefusal("::ffff:127.0.0.1", true)).toBeNull();
    for (const ip of ["10.0.0.1", "169.254.169.254", "192.168.0.1", "fc00::1", "::ffff:10.0.0.1", "0.0.0.0"]) expect(addressRefusal(ip, true)).toBeString();
  });

  test("the forms a URL writes one address in are all read as that address", () => {
    // decimal, hex and short forms are the same 127.0.0.1 once the URL is parsed
    for (const host of ["2130706433", "0x7f.0.0.1", "0177.0.0.1", "127.1", "[::ffff:7f00:1]", "[0:0:0:0:0:0:0:1]"]) {
      const hostname = new URL(`https://${host}/a.woff2`).hostname.replace(/^\[|\]$/g, "");
      expect(addressRefusal(hostname)).toMatch(/this machine/);
    }
  });

  test("what is printed of an address has no query, no password and nothing a terminal acts on", () => {
    expect(printableUrl("https://user:pw@fonts.example.com/a%1b.woff2?token=abc#x")).toBe("https://fonts.example.com/a%1b.woff2");
    expect(printableUrl("not one")).toBe("that address");
  });
});

describe("the fetch", () => {
  const fails = async (url: string, why: RegExp, over: Parameters<typeof fetchFontUrl>[1] = {}) => {
    await expect(fetchFontUrl(url, { loopback: true, ...over })).rejects.toThrow(why);
  };

  test("a host of this machine is refused unless it was asked for, before a request is made", async () => {
    asked.length = 0;
    await expect(fetchFontUrl(`https://127.0.0.1:${server.port}/inter.woff2`)).rejects.toThrow(/this machine.*--allow-loopback.*\[BORGO_E4125\]$/);
    await expect(fetchFontUrl(`${base}/inter.woff2`)).rejects.toThrow(/plain http.*\[BORGO_E4125\]$/);
    expect(asked).toEqual([]);
  });

  test("a name that resolves to a private address is refused by the address, whatever the name says - one private answer among public ones is enough", async () => {
    asked.length = 0;
    const lookups: string[] = [];
    const lookup = (answers: string[]) => async (host: string) => {
      lookups.push(host);
      return answers;
    };
    await expect(fetchFontUrl("https://fonts.example.test/a.woff2", { lookup: lookup(["10.0.0.5"]) })).rejects.toThrow(/fonts\.example\.test is a private network.*\(10\.0\.0\.5\).*\[BORGO_E4125\]$/);
    await expect(fetchFontUrl("https://fonts.example.test/a.woff2", { lookup: lookup(["93.184.216.34", "169.254.169.254"]) })).rejects.toThrow(/link-local/);
    await expect(fetchFontUrl("https://fonts.example.test/a.woff2", { lookup: lookup(["::ffff:127.0.0.1"]) })).rejects.toThrow(/this machine/);
    await expect(fetchFontUrl("https://fonts.example.test/a.woff2", { lookup: lookup([]) })).rejects.toThrow(/resolves to no address/);
    await expect(
      fetchFontUrl("https://fonts.example.test/a.woff2", {
        lookup: async () => {
          throw Object.assign(new Error("x"), { code: "ENOTFOUND" });
        },
      }),
    ).rejects.toThrow(/does not resolve \(ENOTFOUND\)/);
    // --allow-loopback does not open a private network
    await expect(fetchFontUrl("https://fonts.example.test/a.woff2", { loopback: true, lookup: lookup(["192.168.1.10"]) })).rejects.toThrow(/private network/);
    expect(lookups.length).toBe(5);
    expect(asked).toEqual([]);
  });

  test("a font is taken by its bytes, whatever its address ends in and whatever type the host says", async () => {
    const got = await fetchFontUrl(`${base}/lies.woff2`, { loopback: true });
    expect(got.format).toBe("truetype");
    expect(sha256Hex(got.bytes)).toBe(sha256Hex(TTF));
  });

  test("a redirect is followed three times, held each time to the rules of the first address", async () => {
    expect(MAX_URL_REDIRECTS).toBe(3);
    const got = await fetchFontUrl(`${base}/hop1`, { loopback: true });
    expect(got.url).toBe(`${base}/inter.woff2`);
    await fails(`${base}/hop0`, /more than 3 redirects.*\[BORGO_E4125\]$/);
    await fails(`${base}/loop`, /more than 3 redirects/);
    asked.length = 0;
    // the metadata address of a cloud, a private host, a file, plain http to another host, a password: each refused at the hop
    await fails(`${base}/to-metadata`, /the redirect to http:\/\/169\.254\.169\.254\/latest.* is plain http.*\[BORGO_E4125\]$/);
    await fails(`${base}/to-private`, /10\.0\.0\.7 is a private network/);
    await fails(`${base}/to-file`, /the redirect to .* is file:/);
    await fails(`${base}/to-http`, /plain http/);
    await fails(`${base}/to-credentials`, /a name or a password/);
    await fails(`${base}/nowhere`, /answered 302 with no address.*\[BORGO_E4126\]$/);
    // nothing was asked but the six addresses that redirected
    expect(asked).toEqual(["/to-metadata", "/to-private", "/to-file", "/to-http", "/to-credentials", "/nowhere"]);
  });

  test("what is not a font is refused: a page, a stylesheet, an error, an answer too large by its header or by its bytes", async () => {
    await fails(`${base}/page.woff2`, /is not a font.*reads as a page or a stylesheet.*\[BORGO_E4126\]$/);
    await fails(`${base}/sheet.css`, /is not a font.*the address of the font file itself/);
    await fails(`${base}/missing`, /answered 404.*\[BORGO_E4126\]$/);
    await fails(`${base}/sheet.css`, /is 50 bytes, past the 10 borgo takes/, { max: 10 });
    const started = performance.now();
    await fails(`${base}/big-stream`, /sent more than the 8388608 bytes/);
    expect(performance.now() - started).toBeLessThan(15_000);
    await fails(`${base}/big-stream`, /sent more than the 1000 bytes/, { max: 1000 });
  });
});

describe("borgo font add --url", () => {
  test("the argv: --url with --weight and --style, and not with the catalogue's options", () => {
    const ok = parseFontArgv(["add", "Acme", "Sans", "--url", "https://fonts.example.com/acme.woff2", "--weight", "100-900", "--style", "italic", "--preload"]);
    expect(ok).toMatchObject({ ok: true, command: "add", options: { family: "Acme Sans", url: "https://fonts.example.com/acme.woff2", weight: "100 900", style: "italic", preload: true, allowLoopback: false } });
    expect(parseFontArgv(["add", "Acme", "--url", "https://fonts.example.com/a.woff2", "--weight", "700"])).toMatchObject({ ok: true, options: { weight: 700 } });
    const bad = (argv: string[], why: RegExp) => {
      const parsed = parseFontArgv(argv);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.reason).toMatch(why);
    };
    bad(["add", "Acme", "--url", "http://fonts.example.com/a.woff2"], /plain http.*\[BORGO_E4125\]$/);
    bad(["add", "Acme", "--url", "https://u:secret@fonts.example.com/a.woff2"], /a name or a password/);
    // the password is not echoed back
    const echoed = parseFontArgv(["add", "Acme", "--url", "https://u:secret@fonts.example.com/a.woff2"]);
    expect(JSON.stringify(echoed)).not.toContain("secret");
    bad(["add", "Acme", "--url", `${base}/inter.woff2`], /plain http/);
    bad(["add", "Acme", "--url", "https://fonts.example.com/a.woff2", "--weights", "400"], /--weights picks files of the catalogue/);
    bad(["add", "Acme", "--url", "https://fonts.example.com/a.woff2", "--weight", "0"], /--weight is a number/);
    bad(["add", "Acme", "--url", "https://fonts.example.com/a.woff2", "--weight", "900-100"], /--weight is a number/);
    bad(["add", "Acme", "--url", "https://fonts.example.com/a.woff2", "--style", "oblique"], /--style is normal or italic/);
    bad(["add", "Acme", "--weight", "400"], /--weight says what the file of --url is/);
    bad(["add", "Acme", "--allow-loopback"], /--allow-loopback is for --url/);
    expect(parseFontArgv(["add", "Acme", "--url", `${base}/inter.woff2`, "--allow-loopback"])).toMatchObject({ ok: true, options: { allowLoopback: true } });
  });

  test("writes the file, pins its sha256, declares it, and the build reads all three", async () => {
    const dir = scratchApp();
    try {
      const result = await fontAddUrl(options({ url: `${base}/fonts/Inter%20Regular.v4.woff2?token=abc`, weight: 400, preload: true, variable: "--font-sans" }), dir);
      // named from the address, held to letters, digits and dashes, with the extension of its bytes
      expect(result.path).toBe("fonts/inter/inter-regular-v4.woff2");
      expect(result.fontsTs).toBe("created");
      expect(sha256Hex(new Uint8Array(readFileSync(join(dir, result.path))))).toBe(sha256Hex(WOFF2));
      const lock = readFontLock(dir)!;
      // the query, which may hold a token, is in no file
      expect(lock).toEqual({ version: 1, files: { "fonts/inter/inter-regular-v4.woff2": { url: `${base}/fonts/Inter%20Regular.v4.woff2`, sha256: sha256Hex(WOFF2), size: WOFF2.length } } });
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).not.toContain("token");
      expect(readFileSync(join(dir, "fonts.lock.json"), "utf8")).not.toContain("token");
      const declared = (await readFonts(dir))!;
      expect(declared).toEqual([{ family: "Inter", variable: "--font-sans", src: [{ path: "fonts/inter/inter-regular-v4.woff2", weight: 400, preload: true }] }]);
      const plan = await planFonts(declared, dir, { cache: false });
      expect(plan.files).toHaveLength(1);

      // a second file of the family is written and pinned, and its line is printed to add
      const bold = await fontAddUrl(options({ url: `${base}/bold.woff2`, weight: 700 }), dir);
      expect(bold.fontsTs).toEqual({ reason: "fonts.ts already declares Inter: add the line to its src", snippet: '{ path: "fonts/inter/bold.woff2", weight: 700 },' });
      expect(Object.keys(readFontLock(dir)!.files)).toEqual(["fonts/inter/bold.woff2", "fonts/inter/inter-regular-v4.woff2"]);

      // the same address again is the same bytes: nothing to force
      await fontAddUrl(options({ url: `${base}/bold.woff2`, weight: 700 }), dir);
      // other bytes at a path already taken are refused without --force
      mkdirSync(join(dir, "fonts/inter"), { recursive: true });
      writeFileSync(join(dir, "fonts/inter/bold.woff2"), WOFF2);
      await expect(fontAddUrl(options({ url: `${base}/bold.woff2`, weight: 700 }), dir)).rejects.toThrow(/already there, with other bytes.*--force/);
      await fontAddUrl(options({ url: `${base}/bold.woff2`, weight: 700, force: true }), dir);
      expect(sha256Hex(new Uint8Array(readFileSync(join(dir, "fonts/inter/bold.woff2"))))).toBe(sha256Hex(BOLD));

      // removing the family takes its files and its line of the lock
      await fontRemove("Inter", false, dir);
      expect(existsSync(join(dir, "fonts/inter/inter-regular-v4.woff2"))).toBe(false);
      expect(Object.keys(readFontLock(dir)!.files)).toEqual(["fonts/inter/bold.woff2"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("a file that is no longer the bytes pinned stops the build, and so does a lock that does not read", async () => {
    const dir = scratchApp();
    try {
      const result = await fontAddUrl(options({ url: `${base}/inter.woff2` }), dir);
      const declared = (await readFonts(dir))!;
      await planFonts(declared, dir, { cache: false });
      // another whole font in its place: the structure is fine, the bytes are not the ones pinned
      writeFileSync(join(dir, result.path), BOLD);
      await expect(planFonts(declared, dir, { cache: false })).rejects.toThrow(
        new RegExp(`is not the file fonts\\.lock\\.json pins: its sha256 is ${sha256Hex(BOLD)}.*was ${sha256Hex(WOFF2)}.*--force.*\\[BORGO_E4123\\]$`),
      );
      writeFileSync(join(dir, result.path), WOFF2);
      await planFonts(declared, dir, { cache: false });
      for (const [text, why] of [
        ["{", /is not JSON/],
        ['{"version":2,"files":{}}', /not a lock of version 1/],
        ['{"version":1,"files":[]}', /not a lock of version 1/],
        ['{"version":1,"files":{"fonts/inter/inter.woff2":{"url":"x","sha256":"abc","size":1}}}', /an entry for "fonts\/inter\/inter.woff2" that is not/],
      ] as const) {
        writeFileSync(join(dir, "fonts.lock.json"), text);
        await expect(planFonts(declared, dir, { cache: false })).rejects.toThrow(why);
        await expect(planFonts(declared, dir, { cache: false })).rejects.toThrow(/\[BORGO_E4124\]$/);
      }
      // a file the lock does not name is held to nothing but being a font
      writeFileSync(join(dir, "fonts.lock.json"), '{"version":1,"files":{}}');
      writeFileSync(join(dir, result.path), BOLD);
      await planFonts(declared, dir, { cache: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("nothing is written when the answer is refused: no file, no lock, no fonts.ts", async () => {
    const dir = scratchApp();
    try {
      for (const [path, why] of [
        ["/page.woff2", /is not a font/],
        ["/cut.woff2", /is not a font the build would serve.*\[BORGO_E4126\]$/],
        // a key pasted after a font's last byte is not published with it
        ["/tail.woff2", /is not a font the build would serve/],
        ["/missing", /answered 404/],
        ["/to-metadata", /plain http/],
        ["/hop0", /more than 3 redirects/],
      ] as const) {
        await expect(fontAddUrl(options({ url: `${base}${path}` }), dir)).rejects.toThrow(why);
        expect(readdirSync(dir).sort()).toEqual(["index.html", "package.json"]);
      }
      // and outside an app nothing is asked at all
      asked.length = 0;
      await expect(fontAddUrl(options({ url: `${base}/inter.woff2` }), join(dir, "no-app"))).rejects.toThrow(/not the root of a borgo app/);
      expect(asked).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
