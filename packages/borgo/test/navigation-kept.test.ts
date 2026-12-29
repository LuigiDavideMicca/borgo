import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { request } from "node:http";
import { readNavigation } from "../src/navigation-build";
import { SECRET } from "./fixtures/doors-app";
import { permissionAppFiles } from "./fixtures/permission-app";
import { buildApp, canServe, removeApp, startApp, type ServedApp } from "./served-app";

// A page answered as data beside what else 2.0 does with one: components that are kept (borgo-framework/keep), a loader
// that is handed can, usePermissions(), and the sites of sites.ts. What is kept is HTML, and an answer holds none: there
// the component is drawn for whoever asks, and the front's copy of the answer is not made. Whatever the document shows
// of a visitor the answer shows of the same one, and of no other.

const page = (body: string, head = "") => `import { Suspense } from "react";
import { usePermissions } from "borgo-framework/permissions";
import { Gate } from "../components/Gate";
import { ran } from "../lib/doors";
import { All, Late, May, Mine, Where } from "../lib/kept";
export const hydrate = false;
${head}
async function Asks({ what }: { what: string }) {
  const { can } = usePermissions();
  return (await can("secret.read")) ? <p>{ran(what)}</p> : <p>not for you</p>;
}
export default function Page(props: any) {
  return <main>${body}</main>;
}
`;
const files = () => {
  const { "api/api.go": api, "lib/doors.ts": doors, "style.scss": style, "components/Gate.tsx": gate } = permissionAppFiles();
  return {
    "api/api.go": api!, "lib/doors.ts": doors!, "style.scss": style!, "components/Gate.tsx": gate!,
    "package.json": JSON.stringify({ name: "navigation-kept", private: true, type: "module" }),
    "sites.ts": `import { defineSites } from "borgo-framework";
export const sites = defineSites({ default: "family", sites: { family: { origin: "http://family.test" }, other: { origin: "http://other.test" } } });
`,
    "lib/kept.tsx": `import { keep } from "borgo-framework/keep";
import { ran } from "./doors";
export const All = keep("all", { revalidate: 3600, tags: ["all"] }, () => <p title="all">drawn {crypto.randomUUID()}</p>);
export const Mine = keep("mine", { revalidate: 3600, per: ["visitor"] }, (_: object, { session }) => <p>of {(session as { user?: string } | null)?.user ?? "nobody"}</p>);
export const May = keep("may", { revalidate: 3600, can: ["secret.read"] }, async (_: object, { can }) => ((await can("secret.read")) ? <p>{ran("may")}</p> : <p>not for you</p>));
export const Where = keep("where", { revalidate: 3600 }, (_: object, { site }) => <p>at {site!.id}</p>);
export const Late = keep("late", { revalidate: 3600 }, async () => (await new Promise((done) => setTimeout(done, 40)), <p>late <All /></p>));
`,
    "pages/index.tsx": page("<h1>home</h1>"),
    "pages/keeps.tsx": page('<h1>keeps</h1><All /><Mine /><May /><Where /><Gate open={true}><All /><Where /></Gate>'),
    // (a document with a part that comes later is react-dom's, which keeps nothing)
    "pages/keeps-late.tsx": page("<h1>late</h1><Suspense fallback={<i>waits</i>}><Late /></Suspense>"),
    // kept for everybody with a kept component in it, and with one that is one visitor's
    "pages/all.tsx": page("<h1>all</h1><All />", 'export const revalidate = "manual";'),
    "pages/all-mine.tsx": page("<h1>all</h1><Mine />", 'export const revalidate = "manual";'),
    // the same for what is asked with what is handed over
    "pages/given.tsx": page('<h1>{props.may ? props.secret : "not for you"}</h1><Asks what="asks" /><Suspense fallback={<i>waits</i>}><Asks what="late" /></Suspense><Gate open={true}><Asks what="gate" /></Gate>', 'export const loader = async ({ can }: import("borgo-framework").LoaderContext) => { const may = await can("secret.read"); return { may, secret: may ? ran("loader") : "" }; };'),
    "pages/given-loader.tsx": page('<h1>{String(props.may)}</h1>', 'export const revalidate = "manual";\nexport const loader = async ({ can }: import("borgo-framework").LoaderContext) => ({ may: await can("secret.read") });'),
    "pages/given-asks.tsx": page('<h1>asks</h1><Asks what="asks" />', 'export const revalidate = "manual";'),
    // texts side by side, which no document of a server page writes apart
    "pages/texts.tsx": page("<p>{props.a}{props.b}{props.n} and{props.c}</p>", 'export const loader = ({ request }: import("borgo-framework").LoaderContext) => { const q = new URL(request.url).searchParams.get("q") ?? ""; return { a: "a" + q, b: "b", n: 3, c: q }; };'),
  };
};

describe.skipIf(!canServe)("a page by data, and what is kept or asked in it", () => {
  let built: Awaited<ReturnType<typeof buildApp>> | null = null;
  let app: ServedApp;
  let id = "";
  const cookies: Record<string, string> = {};
  type Said = { status: number; headers: Record<string, string | string[] | undefined>; text: string };

  const ask = (path: string, who = "", { host = "family.test", method = "GET", headers = {} }: { host?: string; method?: string; headers?: Record<string, string> } = {}): Promise<Said> =>
    new Promise((resolve, reject) => {
      const at = new URL(app.base);
      const req = request({ host: at.hostname, port: at.port, path, method, headers: { Host: host, ...(cookies[who] ? { Cookie: cookies[who] } : {}), ...headers }, timeout: 20_000 }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("timeout", () => req.destroy(new Error(`${path} did not answer`)));
      req.on("error", reject);
      req.end();
    });
  const nav = (path: string, who = "", host = "family.test") => ask(`${path}${path.includes("?") ? "&" : "?"}__borgo=nav&__borgo_build=${id}`, who, { host, headers: { "X-Borgo-Nav": "1" } });
  const last = (said: Said) => JSON.parse(said.text.trimEnd().split("\n").at(-1)!) as unknown[];
  const drawn = (said: Said) => said.text.match(/drawn (?:",")?[0-9a-f-]{36}|[0-9a-f]{8}-[0-9a-f-]{27}/g)?.map((one) => one.slice(-36)) ?? [];

  beforeAll(async () => {
    built = await buildApp(files(), { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1", BORGO_RENDER_PROCESSES: "1" });
    app = await startApp(built);
    id = readNavigation(`${built.dir}/.borgo`)!.build;
    for (const who of ["ada", "bob", "eve"]) cookies[who] = (await ask(`/api/login/${who}`, "", { method: "POST", headers: { "Sec-Fetch-Site": "same-origin" } })).headers["set-cookie"]!.toString().split(";")[0]!;
  }, 300_000);
  afterAll(async () => {
    await app?.stop();
    if (built) await removeApp(built.dir);
  }, 60_000);

  test("a kept component is drawn into an answer for whoever asks, and its copy is the documents' as before", async () => {
    // (the first pages of a process are react-dom's, which keeps nothing)
    let copy = "";
    for (let i = 0, one = ""; i < 40 && !copy; i++) {
      const now = drawn(await ask("/keeps", "ada"))[0]!;
      if (now === one) copy = now;
      one = now;
    }
    for (const [who, may] of [["ada", true], ["bob", false], ["", false], ["ada", true]] as const) {
      const [document, answer] = [await ask("/keeps", who), await nav("/keeps", who)];
      expect([who, answer.status, last(answer)[0], answer.headers["cache-control"]]).toEqual([who, 200, "z", "private, no-store"]);
      for (const { text } of [document, answer]) {
        expect([who, text.includes(`${SECRET} of may`), text.includes("not for you"), text.includes("at family") || /at (?:",")?family|"family"/.test(text), text.includes("other")]).toEqual([who, may, !may, true, false]);
        for (const one of ["ada", "bob", "nobody"]) expect([who, one, new RegExp(`\\b${one}\\b`).test(text)]).toEqual([who, one, one === (who || "nobody")]);
      }
      // (the copy is what every document is given. An answer has no HTML of it, and no copy is made of what it drew)
      expect(drawn(document)[0]).toBe(copy!);
      expect(drawn(answer).length).toBe(2);
      expect(drawn(answer)).not.toContain(copy!);
      expect(answer.text).not.toContain('["r"');
    }
    const late = await nav("/keeps-late");
    expect([last(late)[0], /^\["w"/m.test(late.text), drawn(late).length]).toEqual(["z", true, 1]);
  }, 60_000);

  test("a page kept for everybody with one in it is kept as a document, and its answer is drawn for each", async () => {
    const [one, two] = [await ask("/all"), await ask("/all")];
    expect([two.headers["x-borgo-cache"], drawn(two)]).toEqual(["hit", drawn(one)]);
    const answers = [await nav("/all"), await nav("/all", "ada"), await nav("/all")];
    for (const said of answers) expect([said.status, last(said)[0], said.headers["x-borgo-cache"] === "hit", drawn(said).length, Object.keys(said.headers).filter((name) => /unkept|kept|nav-private/.test(name))]).toEqual([200, "z", false, 1, []]);
    expect(new Set(answers.flatMap(drawn)).size).toBe(3);
    // (and the document's copy stands)
    expect([(await ask("/all")).headers["x-borgo-cache"], drawn(await ask("/all"))]).toEqual(["hit", drawn(one)]);
    expect(app.said()).toContain("is not kept in an answer to a navigation");
    for (const who of ["ada", "bob", "", "ada"]) for (const said of [await ask("/all-mine", who), await nav("/all-mine", who)]) expect([who, new RegExp(`\\b${who || "nobody"}\\b`).test(said.text), said.headers["x-borgo-cache"] === "hit"]).toEqual([who, true, false]);
  }, 60_000);

  test("what a page asks with the can it is given, or with usePermissions(), is its visitor's in an answer too", async () => {
    for (let round = 0; round < 2; round++)
      for (const [who, may] of [["ada", true], ["bob", false], ["", false]] as const) {
        const [document, answer] = await Promise.all([ask("/given", who), nav("/given", who)]);
        expect([who, answer.status, last(answer)[0]]).toEqual([who, 200, "z"]);
        for (const { text } of [document, answer]) for (const what of ["loader", "asks", "late", "gate"]) expect([who, what, text.includes(`${SECRET} of ${what}`)]).toEqual([who, what, may]);
        // a page that is kept for everybody, unless it asks: then neither of its two doors is
        for (const path of ["/given-loader", "/given-asks"]) {
          const both = await Promise.all([ask(path, who), nav(path, who)]);
          for (const said of both) expect([who, path, said.status, said.text.includes(path === "/given-asks" ? SECRET : '"h1",{},"true"') || said.text.includes("<h1>true"), said.headers["cache-control"], said.headers["x-borgo-cache"] === "hit", said.headers["x-borgo-private-render"]]).toEqual([who, path, 200, may, "private, no-store", false, undefined]);
        }
      }
    // a question nobody answers
    for (const path of ["/given", "/given-loader", "/given-asks"]) {
      const [document, answer] = [await ask(path, "eve"), await nav(path, "eve")];
      expect([path, document.status, answer.status, last(answer).slice(0, 1), last(answer)[2], answer.text.includes(SECRET)]).toEqual([path, 503, 503, ["load"], "error", false]);
    }
  }, 60_000);

  test("the site of an answer is its host's, in a kept component too", async () => {
    for (const site of ["family", "other", "family"]) {
      const [document, answer] = [await ask("/keeps", "", { host: `${site}.test` }), await nav("/keeps", "", `${site}.test`)];
      for (const { text } of [document, answer]) expect([site, text.includes(site), text.includes(site === "other" ? "family" : "other")]).toEqual([site, true, false]);
    }
  });

  test("texts side by side are one text of the document, and each its own in an answer", async () => {
    expect((await ask("/texts?q=x")).text).toContain("<p>axb3 andx</p>");
    expect((await ask("/texts")).text).toContain("<p>ab3 and</p>");
    const [some, none] = [await nav("/texts?q=x"), await nav("/texts")];
    expect(some.text).toContain('"ax","b",3,"x"]');
    expect(none.text).toContain('"a","b",3,null]');
  });
});
