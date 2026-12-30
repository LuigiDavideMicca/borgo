import { cypress, disc, facets, footprint, grain, hill, piece, seeded, town, type House, type Kind, type Point } from "@/lib/inlay";

// The pictures of the site, cut by lib/inlay.ts: the village of the home page
// and of the 404, the plan a request is followed on, the eight buildings of
// "inside the walls", the hill the home ends on. Each is made once, when this
// module loads on the server, and is text from then on.

export const Cut = ({ html, box, className, label, fit }: { html: string; box: string; className: string; label?: string; fit?: string }) => (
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

// the street all the buildings stand on, cut once, in two lengths: from a
// building's own edge to past the end of the row, and the one before the first
const STREET = (() => {
  const length = (id: string, from: number, to: number) => {
    let o = "";
    // from behind the houses to before them: they stand on it, back corner too
    for (let i = from; i < to; i++) o += piece(i % 3 === 0 ? "n" : "k", ((i * 5) % 12) + 12, [[i * 94 - 8, 154], [i * 94 + 86, 154], [i * 94 + 52, 200], [i * 94 - 42, 200]]);
    return `<g id="${id}" class="cut">${o}</g>`;
  };
  return length("street", 0, 12) + length("west", -8, 0);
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

// where the name of each piece stands once the joints are open: in the sky or
// on the near hill, never on another house, with a line to its own
const NAMED: Record<string, { at: Point; to: Point }> = {
  "code 0": { at: [748, 470], to: [890, 522] },
  "code 1": { at: [1306, 494], to: [1204, 584] },
  "code 2": { at: [802, 834], to: [802, 752] },
  "code 3": { at: [1010, 834], to: [1010, 730] },
  "kept 0": { at: [1134, 334], to: [1134, 366] },
  "kept 1": { at: [735, 560], to: [818, 620] },
};
const tag = (words: string, kind: Kind, { at: [x, y], to }: { at: Point; to: Point }) => {
  const w = Math.round(words.length * 8.6 + 22);
  return {
    line: `<path class="lead" d="M${x} ${y}L${to.join(" ")}"/>`,
    name: `<g class="tag ${kind}"><rect x="${Math.round(x - w / 2)}" y="${y - 13}" width="${w}" height="26" rx="13"/><text x="${x}" y="${y + 5}">${words}</text></g>`,
  };
};

const count = { all: 0, code: 0, kept: 0 };

const LAND = (() => {
  const rnd = seeded(977);
  // low where the words of the page are, high behind the village
  let o = hill("m", (x) => 806 - 200 / (1 + Math.exp((790 - x) / 52)) + 16 * Math.sin(x / 210), -1500, 2300, 160, 1000, 187);
  o += hill("n", (x) => Math.min(940, BASE + 24 + (Math.abs(x - CX) / 330) ** 1.7 * 120), CX - 800, CX + 760, 103, 1000, 150);
  const houses: House[] = ROWS.flatMap((row, j) =>
    row.map(([x, w, h, kind, roof]) => ({ x: CX + x - 20, y: BASE + 44 + j * 50 + (Math.abs(x + 20) / 300) ** 2 * 46, w, h, kind, roof, door: j === 3 })),
  );
  let [lines, names] = ["", ""];
  town(rnd, houses).forEach((drawn, i) => {
    const at = houses[i]!;
    const kind = at.kind!;
    count.all++;
    if (kind === "plain") {
      o += `<g class="pc k0">${drawn}</g>`;
      return;
    }
    const nth = count[kind]++;
    o += `${footprint(at)}<g class="pc up">${drawn}</g>`;
    const { line, name } = tag(kind === "code" ? LIVE[nth]! : "kept", kind, NAMED[`${kind} ${nth}`]!);
    lines += line;
    names += name;
  });
  if (count.code !== LIVE.length) throw new Error("the village has a yellow house for each live piece of the home page, and no other");
  for (const [x, y, h] of [[-345, 290, 150], [-318, 300, 104], [290, 275, 170], [322, 290, 120], [352, 312, 86], [-385, 322, 90]] as const) o += cypress(CX + x, BASE + y - 20, h);
  // the near hill reaches further down than the picture, for a taller page
  o += hill("k", (x) => BASE + 252 + 20 * Math.sin((x / 1440) * 6 + 2.6), -1500, 2300, 131, 1400, 480);
  return `${o}${lines}${names}`;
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

// where each part of borgo stands inside the walls: the door its way ends at,
// and its name, over the roof, clear of every way. The names are the plain
// ones: the drawing helps, the word tells
const SQUARE: Point = [450, 492];
const PLACE = {
  front: { name: "Go front", sign: [566, 728], way: [[450, 640]] },
  bun: { name: "Bun + Intarsio", sign: [252, 338], way: [[209, 502], [209, 478]] },
  api: { name: "Your API, in Go", sign: [448, 142], way: [[426, 306]] },
  db: { name: "Database", sign: [654, 246], way: [[655, 378], [655, 366]] },
  cache: { name: "Cache", sign: [669, 446], way: [[560, 586], [629, 586], [629, 566]] },
} as const satisfies Record<string, { name: string; sign: Point; way: readonly Point[] }>;
type Place = keyof typeof PLACE;

/** the three requests: the ways that are used, the walk along them, and the order its places are met in */
const REQUESTS: Array<{ ways: Place[]; walk: Place[]; stops: Place[] }> = [
  { ways: ["front", "bun", "api", "db", "cache"], walk: ["front", "bun", "api", "db", "bun", "cache"], stops: ["front", "bun", "api", "cache"] },
  { ways: ["front", "cache"], walk: ["front", "cache", "front"], stops: ["front", "cache"] },
  { ways: ["front", "api", "db", "cache"], walk: ["front", "api", "db", "api", "cache"], stops: ["front", "api", "db", "cache"] },
];
const line = (points: readonly Point[]) => `M${points.map((p) => p.join(" ")).join("L")}`;
// every way starts at the square; the gate's goes on outside the walls
const OUTSIDE = "M450 728L450 800";
const WAYS = REQUESTS.map((r) => r.ways.map((p) => line([SQUARE, ...PLACE[p].way])).join("") + OUTSIDE);
const WALKS = REQUESTS.map((r) => line([[450, 800], ...r.walk.flatMap((p, i) => [...(i ? [SQUARE] : []), ...PLACE[p].way, ...(i < r.walk.length - 1 ? [...PLACE[p].way].reverse() : [])])]));

const PLAN = (() => {
  const rnd = seeded(31);
  // the land around, more of it than most windows show
  let o = facets(rnd, [-260, -420, 1720, 1560], 9, 8, 90, (i, j, half) => ["m", "n", "k", "n"][(i * 3 + j * 2 + half) % 4]!, true);
  // the walls, sixteen lengths of them, and the ground they hold
  const corner = (i: number): Point => {
    const t = Math.PI / 2 + (i * Math.PI) / 8;
    return [450 + 352 * Math.cos(t), 400 + 316 * Math.sin(t)];
  };
  const inside = Array.from({ length: 16 }, (_, i) => corner(i));
  for (let i = 0; i < 16; i += 2) o += piece("g", i * 3 + 1, [[450, 390], inside[i]!, inside[(i + 1) % 16]!, inside[(i + 2) % 16]!]);
  const wall = (i: number) => {
    const [[ax, ay], [bx, by]] = [inside[i]!, inside[(i + 1) % 16]!];
    return `<g class="stands">${piece(ax > bx ? "w" : "d", i * 5 + 1, [[ax, ay], [bx, by], [bx, by - 26], [ax, ay - 26]])}</g>`;
  };
  for (let i = 4; i < 12; i++) o += wall(i);
  WAYS.forEach((d, i) => (o += `<path class="road r${i}" d="${d}"/>`));
  const houses: House[] = [
    // the rest of the village, off the ways
    { x: 262, y: 236, w: 46, h: 38 }, { x: 176, y: 296, w: 42, h: 34 }, { x: 566, y: 200, w: 46, h: 38 }, { x: 737, y: 452, w: 37, h: 33 },
    { x: 292, y: 610, w: 50, h: 40 }, { x: 206, y: 574, w: 40, h: 34 }, { x: 346, y: 424, w: 40, h: 34 }, { x: 540, y: 660, w: 44, h: 36 },
    // Bun, where pages are made: its yard has a second, yellow house
    { x: 170, y: 470, w: 78, h: 58, door: true, windows: [1, 2] }, { x: 294, y: 470, w: 42, h: 36, kind: "code", door: true, windows: [0, 0] },
    // the API, a town hall with its tower
    { x: 486, y: 288, w: 34, h: 74, roof: "point", windows: [1, 1] }, { x: 380, y: 300, w: 92, h: 62, door: true, windows: [1, 3] },
    // the database, two strong rooms
    { x: 704, y: 350, w: 44, h: 46, windows: [0, 0] }, { x: 622, y: 360, w: 66, h: 56, door: true, windows: [0, 0] },
    // the cache: what is kept is blue
    { x: 686, y: 552, w: 42, h: 40, kind: "kept", windows: [0, 0] }, { x: 592, y: 560, w: 74, h: 54, kind: "kept", door: true, windows: [1, 2] },
  ];
  houses.sort((a, b) => a.y - b.y);
  o += town(rnd, houses).join("");
  for (const [x, y, h] of [[536, 402, 58], [554, 412, 40], [262, 600, 46], [150, 470, 44]] as const) o += cypress(x, y, h);
  // the near walls, then the gate in them
  for (const i of [12, 13, 14, 15, 0, 1, 2, 3]) o += wall(i);
  const gate: House[] = [{ x: 484, y: 728, w: 34, h: 82, roof: "point", windows: [1, 1] }, { x: 422, y: 728, w: 56, h: 56, arch: true, windows: [0, 0] }, { x: 382, y: 728, w: 34, h: 82, roof: "point", windows: [1, 1] }];
  o += `<g class="stands">${town(rnd, gate).join("")}</g>`;
  for (const [x, y, h] of [[60, 660, 120], [90, 680, 84], [842, 670, 130], [872, 690, 92], [822, 170, 84]] as const) o += cypress(x, y, h);
  return o;
})();

const SIGNS = (Object.keys(PLACE) as Place[])
  .map((p) => {
    const { name, sign } = PLACE[p];
    const numbers = REQUESTS.map((r, i) => {
      const at = r.stops.indexOf(p);
      return at < 0 ? "" : `<g class="stop r${i}"><circle r="14"/><text y="5.5">${at + 1}</text></g>`;
    }).join("");
    const on = REQUESTS.flatMap((r, i) => (r.ways.includes(p) ? [`on${i}`] : [])).join(" ");
    const [sx, anchor, nx] = p === "front" ? [22, "start", 0] : [12, "middle", -Math.round(name.length * 5.2 + 14)];
    return `<g class="sign ${p} ${on}" transform="translate(${sign.join(" ")})"><g class="grow"><text x="${sx}" y="7" text-anchor="${anchor}">${name}</text><g transform="translate(${nx} 0)">${numbers}</g></g></g>`;
  })
  .join("");

/** the village from above, with the roads of the three requests */
export function Plan() {
  return (
    <Cut
      html={`${PLAN}${WALKS.map((d, i) => `<circle class="walker r${i}" r="9" style="offset-path:path('${d}')"/>`).join("")}${SIGNS}`}
      box="0 0 900 760"
      className="plan"
      label="Plan of a walled village. At the gate stands the Go front; inside are Bun with Intarsio, your API in Go, the database and, in blue, the cache."
    />
  );
}

// ---------------------------------------------------------- the buildings

type Part = House | { tree: [number, number, number] };
const BUILDINGS = {
  pages: [{ x: 0, y: 176, w: 62, h: 84, door: true }, { x: 98, y: 176, w: 42, h: 64, kind: "kept", windows: [1, 1] }, { x: 168, y: 176, w: 36, h: 36, kind: "code", door: true, windows: [0, 0] }],
  api: [{ x: 106, y: 176, w: 32, h: 96, roof: "point", windows: [1, 1] }, { x: 34, y: 176, w: 70, h: 62, arch: true, windows: [0, 0] }, { x: 0, y: 176, w: 32, h: 96, roof: "point", windows: [1, 1] }],
  data: [{ x: 0, y: 176, w: 80, h: 58, windows: [0, 0], door: true }, { x: 120, y: 176, w: 62, h: 74, windows: [1, 2] }],
  access: [{ x: 0, y: 176, w: 64, h: 116, roof: "flat", door: true, windows: [2, 2] }, { x: 98, y: 176, w: 76, h: 48, windows: [1, 3] }],
  realtime: [{ x: 0, y: 176, w: 46, h: 42, door: true, windows: [0, 0] }, { x: 74, y: 176, w: 42, h: 124, roof: "point", windows: [2, 1], door: true }, { tree: [152, 180, 70] }],
  jobs: [{ x: 0, y: 176, w: 54, h: 60, door: true, windows: [1, 2] }, { x: 82, y: 176, w: 46, h: 50, windows: [1, 2] }, { x: 154, y: 176, w: 40, h: 42, door: true, windows: [0, 0] }],
  files: [{ x: 0, y: 176, w: 114, h: 56, arch: true, windows: [0, 0] }, { tree: [180, 180, 88] }],
  online: [{ tree: [12, 180, 92] }, { tree: [32, 182, 62] }, { x: 50, y: 176, w: 60, h: 62, arch: true, windows: [0, 0] }, { x: 142, y: 176, w: 38, h: 94, roof: "point", windows: [2, 1] }],
} satisfies Record<string, Part[]>;
export type Building = keyof typeof BUILDINGS;

const BUILT = Object.fromEntries(
  Object.entries(BUILDINGS as Record<string, Part[]>).map(([name, parts], i) => {
    const rnd = seeded(500 + i * 77);
    return [name, `<use href="#street"/><use class="west" href="#west"/>${name === "realtime" ? `<g class="on"><use href="#street" x="1128"/><use href="#street" x="2256"/></g>` : ""}` + parts.map((p) => ("tree" in p ? cypress(...p.tree) : town(rnd, [p])[0]!)).join("")];
  }),
) as Record<Building, string>;

export const BuildingOf = ({ name }: { name: Building }) => <Cut html={BUILT[name]} box="0 0 210 200" className="building" fit="xMinYMax meet" />;

// ------------------------------------------------- the hill the page ends on

const LAST = (() => {
  const rnd = seeded(808);
  let o = hill("n", (x) => 170 - 60 * Math.sin((x / 1440) * 3.2 + 0.4), -2600, 1700, 150, 330, 150);
  const home: House = { x: 1150, y: 236, w: 78, h: 74, kind: "code", door: true };
  o += cypress(1108, 242, 140) + cypress(1130, 250, 96) + town(rnd, [home])[0]! + cypress(1300, 246, 112);
  return o + hill("k", (x) => 262 + 14 * Math.sin((x / 1440) * 5 + 1.9), -2600, 1700, 131, 332, 90);
})();

export const LastHill = () => <Cut html={LAST} box="0 0 1440 320" className="last" fit="xMaxYMax meet" />;
