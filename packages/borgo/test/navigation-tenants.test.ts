import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { readNavigation } from "../src/navigation-build";
import { buildApp, canServe, removeApp, startApp, type ServedApp } from "./served-app";

// The door of a navigation by data in an app with tenants: e2e/fixtures/tenants, its pages server pages. Whose an answer
// is, is what the host says and nothing else, as of every other door of the app (docs/design/tenancy.md)

const FIXTURE = join(import.meta.dir, "../../../e2e/fixtures/tenants");
const marks = { acme: ["Acme", "acme", "#aa0011", "anvils"], globex: ["Globex", "globex", "#0011bb", "domes"] } as const;
type Id = keyof typeof marks;
type Said = { status: number; type: string; headers: Record<string, string | string[] | undefined>; text: string };

function tenantFiles() {
  const files: Record<string, string> = {};
  for (const one of readdirSync(FIXTURE, { recursive: true, withFileTypes: true })) {
    if (!one.isFile()) continue;
    const path = join(one.parentPath, one.name).slice(FIXTURE.length + 1).replaceAll("\\", "/");
    if (!path.includes("(.)")) files[path] = readFileSync(join(FIXTURE, path), "utf8").replaceAll("\r\n", "\n");
  }
  const index = files["pages/index.tsx"]!;
  // (a server page draws no state: the button is what hydrates it, and goes)
  files["pages/index.tsx"] = index.replace('import { useState } from "react";\n', "").replace("  const [clicks, setClicks] = useState(0);\n", "").replace(/ {6}<button id="hydrated"[^]*?<\/button>\n/, "").replace(/ {6}<form method="post">[^]*?<\/form>\n/, "").replace("CsrfField, ", "");
  // (the document of a page with a client component says the build it is of)
  files["components/Name.tsx"] = '"use client";\nimport { useTenant } from "borgo-framework";\nexport const Name = () => <b>{useTenant().data.name}</b>;\n';
  files["pages/tab.tsx"] = 'import { Name } from "../components/Name";\nimport { Island } from "borgo-framework";\nexport default () => <main><Name /><Island name="Badge" /><Island name="Badge" /></main>;\n';
  // (a component that is kept for each tenant, in a page of each request and in one that is kept itself)
  files["lib/kept.tsx"] = 'import { keep } from "borgo-framework/keep";\nexport const Named = keep("named", { revalidate: 3600 }, (_: object, { tenant }) => <b>{(tenant as any).data.name}</b>);\n';
  files["pages/keeps.tsx"] = 'import { Named } from "../lib/kept";\nexport default () => <main><Named /></main>;\n';
  files["pages/keeps-all.tsx"] = files["pages/keeps.tsx"] + "export const revalidate = 300;\n";
  for (const path of Object.keys(files)) if (/^pages\/.*\.tsx$/.test(path) && !/_layout|\(@|static/.test(path)) files[path] += "\nexport const hydrate = false;\n";
  return files;
}

describe.skipIf(!canServe)("an answer is of the tenant of its host", () => {
  let built: Awaited<ReturnType<typeof buildApp>> | null = null;
  let app: ServedApp;
  const ids: Record<string, string> = {};

  const ask = (host: string, path: string, init: { method?: string; headers?: Record<string, string> } = {}): Promise<Said> =>
    new Promise((resolve, reject) => {
      const at = new URL(app.base);
      const req = request({ host: at.hostname, port: at.port, path, method: init.method ?? "GET", headers: { Host: host, ...init.headers }, timeout: 20_000 }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode!, type: String(res.headers["content-type"]), headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("timeout", () => req.destroy(new Error(`${host}${path} did not answer`)));
      req.on("error", reject);
      req.end();
    });
  const nav = (host: string, path: string, build: string, headers: Record<string, string> = {}) => ask(host, `${path}?__borgo=nav&__borgo_build=${build}`, { headers: { "X-Borgo-Nav": "1", ...headers } });
  const last = (said: Said) => JSON.parse(said.text.trimEnd().split("\n").at(-1)!) as unknown[];
  // the build a tab that has this host's document is of
  const tabOf = async (host: string) => /__BORGO_NAV__=\["([0-9a-f]{16})","nav-[\w-]+\.js"/.exec((await ask(host, "/tab")).text)?.[1] ?? "";
  const change = async (query: string) => expect((await ask("acme.localhost", `/api/change?${query}`, { method: "POST", headers: { "Sec-Fetch-Site": "same-origin" } })).text).toBe('{"error":""}\n');

  beforeAll(async () => {
    built = await buildApp(tenantFiles(), { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1", BORGO_TENANT_TTL: "600s" });
    app = await startApp(built);
    for (const id of ["acme", "globex"]) ids[id] = await tabOf(`${id}.localhost`);
  }, 300_000);
  afterAll(async () => {
    await app?.stop();
    if (built) await removeApp(built.dir);
  }, 60_000);

  const paths = ["/", "/static", "/account", "/photos", "/photos/1", "/keeps", "/keeps-all"];

  test("every page of the one and of the other, kept or not, many at once", async () => {
    expect(ids.acme).toMatch(/^[0-9a-f]{16}$/);
    expect([ids.globex === ids.acme, ids.acme === readNavigation(`${built!.dir}/.borgo`)!.build]).toEqual([false, false]);
    const wrong: string[] = [];
    const one = async (id: Id, path: string) => {
      const [document, answer] = await Promise.all([ask(`${id}.localhost`, path), nav(`${id}.localhost`, path, ids[id]!)]);
      const other = marks[id === "acme" ? "globex" : "acme"];
      for (const [door, said] of [["document", document], ["answer", answer]] as const) {
        const foreign = other.filter((mark) => said.text.includes(mark));
        if (said.status !== 200 || foreign.length || /sk-/.test(said.text)) wrong.push(`${id} ${path}, the ${door}: ${said.status} ${foreign} ${said.text.slice(0, 200)}`);
      }
      if (last(answer)[0] !== "z" || !answer.text.includes(marks[id][0])) wrong.push(`${id} ${path}: no page of its own: ${answer.text.slice(0, 200)}`);
      if (answer.headers["cache-control"] !== "private, no-store") wrong.push(`${id} ${path}: ${answer.headers["cache-control"]}`);
      return answer.headers["x-borgo-cache"];
    };
    for (let round = 0; round < 4; round++) await Promise.all((["acme", "globex"] as const).flatMap((id) => paths.flatMap((path) => [one(id, path), one(id, path)])));
    expect(wrong).toEqual([]);
    // (kept, for those that are: the copy is what the rounds after the first were given)
    expect([await one("acme", "/"), await one("globex", "/static"), await one("acme", "/account")]).toEqual(["hit", "hit", undefined]);
    // two names of one tenant that has no Origin: its pages write the name, and each has its own
    expect(await tabOf("shop.localhost")).not.toBe(ids.acme!);
    expect((await nav("shop.localhost", "/", await tabOf("shop.localhost"))).text).toContain("Acme");
  }, 60_000);

  test("a tab of the one at the other is told to load a document, and nothing else", async () => {
    for (const path of paths) {
      const said = await nav("globex.localhost", path, ids.acme!);
      expect([path, last(said).slice(0, 1), last(said)[2], marks.globex.concat(marks.acme as never).filter((mark) => said.text.includes(mark))]).toEqual([path, ["load"], "build", []]);
    }
  });

  // the browser makes the root of an island under it: without one, two bundles of React count their ids from the same start
  test("an island of an answer has an id scope of its own, and no two answers the same", async () => {
    const scopes = await Promise.all([1, 2].map(async () => [...(await nav("acme.localhost", "/tab", ids.acme!)).text.matchAll(/data-borgo-iid":"(\w+)"/g)].map((one) => one[1])));
    expect(scopes.flat().length).toBe(4);
    expect(new Set(scopes.flat()).size).toBe(4);
  });

  test("what a visitor writes of a tenant is not read", async () => {
    for (const headers of [{ "X-Forwarded-Host": "globex.localhost" }, { "X-Borgo-Tenant": "globex.eyJJRCI6Imdsb2JleCJ9" }, { Origin: "http://globex.localhost" }] as Record<string, string>[]) {
      const said = await nav("acme.localhost", "/account", ids.acme!, headers);
      expect([said.status, said.text.includes("Acme"), said.text.includes("lobex")]).toEqual([200, true, false]);
    }
  });

  test("a name nobody has, a store that is down, and a tenant that is no more: refused as the document is", async () => {
    const same = async (host: string, status: number, build = ids.acme!) => {
      for (const path of ["/", "/static", "/account"]) {
        const [document, answer] = [await ask(host, path), await nav(host, path, build)];
        expect([host, path, document.status, answer.status, answer.text === document.text, answer.type.startsWith("application/x-borgo-nav")]).toEqual([host, path, status, status, true, false]);
      }
    };
    await same("nobody.localhost", 404);
    await change("do=down");
    try {
      await same("unheard.localhost", 503);
      // (believed for as long as it was told: the document and the answer alike)
      expect((await nav("acme.localhost", "/", ids.acme!)).status).toBe((await ask("acme.localhost", "/")).status);
    } finally {
      await change("do=up");
    }
    // one that comes, is asked for, and goes
    await change("do=add&id=initech&host=initech.localhost&name=Initech&forget=initech&forget=initech.localhost");
    const its = await tabOf("initech.localhost");
    for (let i = 0; i < 2; i++) expect((await nav("initech.localhost", "/", its)).text).toContain("Initech");
    await change("do=remove&id=initech&forget=initech");
    await same("initech.localhost", 404, its);
  }, 60_000);

  test("a tab that has a configuration of before loads a document, and one that has the new is given it", async () => {
    await change("do=rename&id=globex&name=Renamed&forget=globex");
    const old = await nav("globex.localhost", "/account", ids.globex!);
    expect([last(old)[0], last(old)[2]]).toEqual(["load", "build"]);
    const now = await tabOf("globex.localhost");
    expect(now).not.toBe(ids.globex!);
    for (const path of paths) {
      const said = await nav("globex.localhost", path, now);
      expect([path, said.text.includes("Renamed"), said.text.includes("Globex")]).toEqual([path, true, false]);
    }
  }, 60_000);

  test("an address that moved to the other tenant takes nothing kept with it", async () => {
    await change("do=move&host=shop.localhost&id=globex&forget=shop.localhost");
    const old = await nav("shop.localhost", "/", ids.acme!);
    expect([last(old)[2], old.text.includes("Acme")]).toEqual(["build", false]);
    const said = await nav("shop.localhost", "/", await tabOf("shop.localhost"));
    expect([said.text.includes("Renamed"), said.text.includes("Acme"), said.text.includes("acme")]).toEqual([true, false, false]);
  });
});
