import { cypress, disc, facets, footprint, grain, hill, house, piece, seeded, type House, type Kind, type Point } from "@/lib/inlay";

// The pictures of the site, cut by lib/inlay.ts: the village of the home page
// and of the 404, the plan a request is followed on, the eight buildings of
// "inside the walls", the hill the home ends on. Each is made once, when this
// module loads on the server, and is text from then on.

const Cut = ({ html, box, className, label, fit }: { html: string; box: string; className: string; label?: string; fit?: string }) => (
  <svg
    className={`cut ${className}`}
    viewBox={box}
    preserveAspectRatio={fit}
    role={label ? "img" : undefined}
    aria-label={label}
    aria-hidden={label ? undefined : true}
    focusable="false"
    dangerouslySetInnerHTML={{ __html: html }}
  />
);

// the street all eight buildings stand on, cut once: it runs past the edges of
// every picture, so that eight pictures side by side stand on one street
const STREET = (() => {
  let o = "";
  for (let i = 0, x = -760; x < 1000; i++, x += 94) o += piece(i % 3 === 1 ? "n" : "k", i * 5 + 2, [[x, 168], [x + 94, 168], [x + 70, 200], [x - 24, 200]]);
  return `<g id="street" class="cut">${o}</g>`;
})();

const GRAIN = `<defs>${grain()}${STREET}</defs>`;

/** the grain every picture of a page is filled with: once, before the first of them */
export const Grain = () => <Cut html={GRAIN} box="0 0 1 1" className="grain" />;

// ----------------------------------------------------------- the village

// the pieces of the home page that send code to the browser: one yellow house
// each, and the one place their number is written
export const LIVE = ["Search", "Figures", "Form", "Colours"] as const;

const CX = 1030; // the middle of the village
const BASE = 560;

type Row = Array<[x: number, w: number, h: number, kind: Kind, roof?: "point"]>;
const ROWS: Row[] = [
  [[-140, 54, 96, "plain"], [-60, 44, 250, "plain", "point"], [30, 56, 120, "plain"], [100, 34, 190, "kept", "point"]],
  [[-215, 62, 86, "plain"], [-128, 58, 120, "code"], [-34, 66, 104, "plain"], [62, 60, 92, "plain"], [150, 56, 110, "plain"]],
  [[-285, 60, 72, "plain"], [-196, 70, 84, "kept"], [-92, 66, 96, "plain"], [8, 72, 84, "plain"], [112, 62, 100, "code"], [204, 58, 80, "plain"]],
  [[-240, 64, 58, "code"], [-142, 72, 70, "plain"], [-34, 64, 62, "code"], [62, 74, 72, "plain"], [170, 64, 60, "plain"]],
];

const tag = (x: number, y: number, words: string, kind: Kind) => {
  const w = words.length * 8.6 + 22;
  return `<g class="tag ${kind}"><rect x="${Math.round(x - w / 2)}" y="${Math.round(y - 28)}" width="${Math.round(w)}" height="26" rx="13"/><text x="${Math.round(x)}" y="${Math.round(y - 10)}">${words}</text></g>`;
};

const count = { all: 0, code: 0, kept: 0 };

const LAND = (() => {
  const rnd = seeded(977);
  let o = hill("m", (x) => BASE + 70 - 60 * Math.sin((x / 1440) * 5 + 0.6), -1500, 2300, 160, 900, 187);
  o += hill("n", (x) => Math.min(940, BASE + 24 + (Math.abs(x - CX) / 330) ** 1.7 * 120), CX - 800, CX + 760, 103, 900, 150);
  const houses: string[] = [];
  let tags = "";
  let live = 0;
  ROWS.forEach((row, j) => {
    for (const [x, w, h, kind, roof] of row) {
      const at: House = { x: CX + x - 20, y: BASE + 44 + j * 50 + (Math.abs(x + 20) / 300) ** 2 * 46, w, h, kind, roof, door: j === 3 };
      count.all++;
      if (kind === "plain") {
        houses.push(`<g class="pc k0">${house(rnd, at)}</g>`);
        continue;
      }
      count[kind]++;
      houses.push(`${footprint(at)}<g class="pc up">${house(rnd, at)}</g>`);
      const top = at.y - h - (roof ? w * 0.95 : w * 0.55) - 34;
      tags += tag(at.x + w * 0.7, top, kind === "code" ? LIVE[live++]! : "kept", kind);
    }
  });
  o += houses.join("");
  if (live !== LIVE.length) throw new Error("the village has a yellow house for each live piece of the home page, and no other");
  for (const [x, y, h] of [[-345, 290, 150], [-318, 300, 104], [290, 275, 170], [322, 290, 120], [352, 312, 86], [-385, 322, 90]] as const) o += cypress(CX + x, BASE + y - 20, h);
  o += hill("k", (x) => BASE + 222 + 34 * Math.sin((x / 1440) * 6 + 2.6), -1500, 2300, 131, 905, 187);
  return `${o}<g class="tags">${tags}</g>`;
})();

const SKY = facets(seeded(4211), [0, 0, 1440, 900], 6, 5, 105, () => "s");
const SUN = disc("u", 92);

export const HOUSES = count;

/** the village on its hill, under its sky: by day or by night, as the page is */
export function Scene() {
  return (
    <div className="scene" data-light="">
      <Grain />
      <Cut html={SKY} box="0 0 1440 900" className="sky" fit="xMidYMid slice" />
      <Cut html={SUN} box="0 0 184 184" className="sun" />
      <Cut html={LAND} box="0 0 1440 900" className="land" label="A hill village of white houses with red roofs, made of inlaid pieces of wood. A few houses are yellow and two are blue." />
    </div>
  );
}

// -------------------------------------------------------------- the plan

// where each part of borgo stands inside the walls, and where its name is
// written. The names are the plain ones: the drawing helps, the word tells
const PLACE = {
  front: [450, 640],
  bun: [262, 500],
  api: [450, 318],
  db: [672, 352],
  cache: [640, 566],
} as const satisfies Record<string, Point>;
type Place = keyof typeof PLACE;

const NAMES: Record<Place, [string, number, number]> = {
  front: ["Go front", 520, 716],
  bun: ["Bun + Intarsio", 262, 506],
  api: ["Your API, in Go", 450, 322],
  db: ["Database", 672, 356],
  cache: ["Cache", 640, 572],
};

/** the three requests: the road each takes, and the order its places are met in */
const ROADS: Array<{ line: Place[]; branch?: Place[]; walk: Place[]; stops: Place[] }> = [
  { line: ["front", "bun", "api", "db"], branch: ["front", "cache"], walk: ["front", "bun", "api", "db", "api", "bun", "front", "cache"], stops: ["front", "bun", "api", "cache"] },
  { line: ["front", "cache"], walk: ["front", "cache", "front"], stops: ["front", "cache"] },
  { line: ["front", "api", "db"], branch: ["api", "cache"], walk: ["front", "api", "db", "api", "cache"], stops: ["front", "api", "db", "cache"] },
];
const road = (places: Place[]) => `M${places[0] === "front" ? "450 800L" : ""}${places.map((p) => PLACE[p].join(" ")).join("L")}`;
const WALKS = ROADS.map((r) => road(r.walk));

const PLAN = (() => {
  const rnd = seeded(31);
  // the land around: cut away on the left, where the words are
  // far below, for when the words beside it are long, in larger pieces
  let o = facets(seeded(8), [-40, 860, 1500, 1000], 5, 4, 90, (i, j, half) => ["n", "k", "m", "k"][(i * 3 + j * 2 + half) % 4]!);
  o += facets(rnd, [-40, -380, 1500, 1330], 9, 7, 90, (i, j, half) => ["m", "n", "k", "n"][(i * 3 + j * 2 + half) % 4]!, true);
  // the walls, sixteen lengths of them, and the ground they hold
  const corner = (i: number): Point => {
    const t = Math.PI / 2 + (i * Math.PI) / 8;
    return [450 + 352 * Math.cos(t), 400 + 300 * Math.sin(t)];
  };
  const inside = Array.from({ length: 16 }, (_, i) => corner(i));
  for (let i = 0; i < 16; i += 2) o += piece("g", i * 3 + 1, [[450, 390], inside[i]!, inside[(i + 1) % 16]!, inside[(i + 2) % 16]!]);
  const wall = (i: number) => {
    const [[ax, ay], [bx, by]] = [inside[i]!, inside[(i + 1) % 16]!];
    return piece(ax > bx ? "w" : "d", i * 5 + 1, [[ax, ay], [bx, by], [bx, by - 30], [ax, ay - 30]]);
  };
  for (let i = 4; i < 12; i++) o += wall(i);
  // the roads go under the houses
  ROADS.forEach((r, i) => {
    o += `<path class="road r${i}" d="${road(r.line)}${r.branch ? road(r.branch).replace("450 800L", "") : ""}"/>`;
  });
  const town: Array<House & { tall?: true }> = [
    // unnamed houses, the rest of the village
    { x: 170, y: 330, w: 46, h: 38 }, { x: 250, y: 250, w: 50, h: 44 }, { x: 325, y: 196, w: 46, h: 40 }, { x: 590, y: 212, w: 48, h: 42 },
    { x: 712, y: 470, w: 44, h: 40 }, { x: 150, y: 430, w: 40, h: 36 }, { x: 300, y: 628, w: 48, h: 40 }, { x: 545, y: 648, w: 44, h: 36 }, { x: 520, y: 190, w: 40, h: 34 },
    // Bun, where pages are made: its yard has a second, yellow house
    { x: 196, y: 478, w: 78, h: 62, door: true }, { x: 292, y: 474, w: 40, h: 34, kind: "code" },
    // the API, a town hall with its tower
    { x: 446, y: 256, w: 36, h: 138, roof: "point" }, { x: 390, y: 294, w: 92, h: 62, door: true, windows: [1, 3] },
    // the database, two strong rooms
    { x: 676, y: 318, w: 60, h: 52, windows: [0, 0] }, { x: 622, y: 328, w: 66, h: 56, door: true, windows: [0, 0] },
    // the cache: what is kept is blue
    { x: 660, y: 532, w: 50, h: 46, kind: "kept" }, { x: 592, y: 542, w: 74, h: 54, kind: "kept", door: true },
  ];
  town.sort((a, b) => a.y - b.y);
  for (const h of town) o += house(rnd, h);
  for (const [x, y, h] of [[362, 440, 56], [384, 450, 40], [560, 440, 60], [212, 590, 52], [150, 505, 44]] as const) o += cypress(x, y, h);
  // the near walls, then the gate in them
  for (const i of [12, 13, 14, 15, 0, 1, 2, 3]) o += wall(i);
  o += house(rnd, { x: 402, y: 716, w: 34, h: 82, roof: "point" }) + house(rnd, { x: 432, y: 716, w: 56, h: 56, arch: true, windows: [0, 0] }) + house(rnd, { x: 484, y: 716, w: 34, h: 82, roof: "point" });
  for (const [x, y, h] of [[78, 640, 120], [104, 660, 84], [822, 690, 130], [850, 706, 92], [800, 160, 84]] as const) o += cypress(x, y, h);
  return o;
})();

const SIGNS = (Object.keys(NAMES) as Place[])
  .map((p) => {
    const [words, x, y] = NAMES[p];
    const numbers = ROADS.map((r, i) => {
      const at = r.stops.indexOf(p);
      return at < 0 ? "" : `<g class="stop r${i}"><circle r="14"/><text y="5.5">${at + 1}</text></g>`;
    }).join("");
    const on = ROADS.flatMap((r, i) => (r.stops.includes(p) || r.line.includes(p) ? [`on${i}`] : [])).join(" ");
    const half = Math.round(words.length * 4.2 + 24);
    const [sx, anchor] = p === "front" ? [40, "start"] : [0, "middle"];
    return `<g class="sign ${p} ${on}" transform="translate(${x} ${y})"><g class="grow"><text x="${sx}" y="7" text-anchor="${anchor}">${words}</text><g transform="translate(${p === "front" ? 18 : -half - 8} 0)">${numbers}</g></g></g>`;
  })
  .join("");

/** the village from above, with the roads of the three requests */
export function Plan() {
  return (
    <Cut
      html={`${PLAN}${WALKS.map((d, i) => `<circle class="walker r${i}" r="10" style="offset-path:path('${d}')"/>`).join("")}${SIGNS}`}
      box="0 0 900 760"
      className="plan"
      label="Plan of a walled village. At the gate stands the Go front; inside are Bun with Intarsio, your API in Go, the database and, in blue, the cache."
    />
  );
}

// ---------------------------------------------------------- the buildings

type Part = House | { tree: [number, number, number] };
const BUILDINGS = {
  pages: [{ x: 74, y: 166, w: 46, h: 66, kind: "kept" }, { x: 0, y: 172, w: 62, h: 82, door: true }, { x: 142, y: 172, w: 44, h: 40, kind: "code", door: true }],
  api: [{ x: 0, y: 172, w: 32, h: 96, roof: "point" }, { x: 28, y: 172, w: 74, h: 62, arch: true, windows: [0, 0] }, { x: 98, y: 172, w: 32, h: 96, roof: "point" }],
  data: [{ x: 84, y: 164, w: 74, h: 78, windows: [1, 3] }, { x: 0, y: 172, w: 92, h: 62, windows: [1, 3], door: true }],
  access: [{ x: 60, y: 166, w: 96, h: 48, windows: [1, 3] }, { x: 0, y: 172, w: 64, h: 116, roof: "flat", door: true, windows: [2, 2] }],
  realtime: [{ x: 0, y: 172, w: 44, h: 40, door: true }, { x: 62, y: 172, w: 42, h: 128, roof: "point", windows: [2, 1], door: true }, { tree: [132, 178, 70] }],
  jobs: [{ x: 0, y: 172, w: 58, h: 60, door: true }, { x: 74, y: 170, w: 50, h: 52 }, { x: 142, y: 172, w: 42, h: 44, door: true }],
  files: [{ x: 0, y: 172, w: 120, h: 58, arch: true, windows: [1, 2] }, { tree: [178, 178, 88] }],
  online: [{ tree: [12, 178, 92] }, { tree: [32, 180, 62] }, { x: 48, y: 172, w: 60, h: 64, arch: true, windows: [1, 2] }, { x: 126, y: 172, w: 40, h: 94, roof: "point" }],
} satisfies Record<string, Part[]>;
export type Building = keyof typeof BUILDINGS;

const BUILT = Object.fromEntries(
  Object.entries(BUILDINGS as Record<string, Part[]>).map(([name, parts], i) => {
    const rnd = seeded(500 + i * 77);
    return [name, `<use href="#street"/>` + parts.map((p) => ("tree" in p ? cypress(...p.tree) : house(rnd, p))).join("")];
  }),
) as Record<Building, string>;

export const BuildingOf = ({ name }: { name: Building }) => <Cut html={BUILT[name]} box="0 0 210 200" className="building" fit="xMinYMax meet" />;

// ------------------------------------------------- the hill the page ends on

const LAST = (() => {
  const rnd = seeded(808);
  let o = hill("n", (x) => 150 - 70 * Math.sin((x / 1440) * 3.2 + 0.4), -1500, 2300, 150, 330, 150);
  const home: House = { x: 1090, y: 226, w: 78, h: 74, kind: "code", door: true };
  o += cypress(1048, 232, 150) + cypress(1070, 240, 100) + house(rnd, home) + cypress(1240, 238, 118);
  return o + hill("k", (x) => 236 + 26 * Math.sin((x / 1440) * 5 + 1.9), -1500, 2300, 131, 332, 90);
})();

export const LastHill = () => <Cut html={LAST} box="0 0 1440 320" className="last" fit="xMaxYMax slice" />;
