// The pictures of this site are cut the way an inlay is: flat pieces of dyed
// wood, each with its grain at one of twelve angles. This file is the saw. It
// runs on the server, once, with a fixed seed, and writes SVG as text: a
// picture is in the HTML of its page, and no browser draws it.
//
// A piece has two classes and no colour of its own: its wood ("w" a wall, "y"
// what sends code, "b" what is kept) and its angle ("a0" to "a11", steps of
// fifteen degrees). style.scss turns the two into a colour, by day and by
// night, from where the light stands (--th), so neither a change of theme nor
// the light moving draws anything again. Over each piece lies its grain, a
// pattern shared by every picture of the page: <Grain /> of components/Scene.tsx.

export type Point = readonly [number, number];

/** the same numbers at every build: a picture never changes by itself */
export function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const n = (v: number) => String(Math.round(v));
// "3 -4" is "3-4" to a path, and a few thousand of those are a kilobyte
const pair = (x: number, y: number) => (Math.round(y) < 0 ? `${n(x)}${n(y)}` : `${n(x)} ${n(y)}`);

/** a closed shape, written from corner to corner in whole numbers */
export function outline(points: readonly Point[]): string {
  let [px, py] = [Math.round(points[0]![0]), Math.round(points[0]![1])];
  let d = `M${pair(px, py)}`;
  for (const [x, y] of points.slice(1)) {
    const [rx, ry] = [Math.round(x), Math.round(y)];
    const [dx, dy] = [rx - px, ry - py];
    if (dx || dy) d += dy === 0 ? `h${dx}` : dx === 0 ? `v${dy}` : `l${pair(dx, dy)}`;
    [px, py] = [rx, ry];
  }
  return `${d}z`;
}

/** one piece of wood, and its grain over it */
export function piece(wood: string, angle: number, shape: readonly Point[] | string): string {
  const d = typeof shape === "string" ? shape : outline(shape);
  const a = ((Math.floor(angle) % 12) + 12) % 12;
  return `<path class="${wood} a${a}" d="${d}"/><path d="${d}" fill="url(#g${a})"/>`;
}

/** the grain, at twelve angles: three cuts of wood, each turned four ways */
export function grain(): string {
  const rnd = seeded(4211);
  let out = "";
  for (let a = 0; a < 12; a++) {
    const turn = `patternTransform="rotate(${a * 15})"`;
    if (a > 2) {
      out += `<pattern id="g${a}" href="#g${a % 3}" ${turn}/>`;
      continue;
    }
    let lines = "";
    for (let y = 1; y < 39; y += 2.4 + rnd() * 4) {
      lines += `<path d="M0 ${y.toFixed(1)}q30 ${(rnd() * 4 - 2).toFixed(1)} 60 0t60 0" stroke-width="${(0.4 + rnd() * 0.9).toFixed(1)}" opacity="${(0.05 + rnd() * 0.13).toFixed(2)}"/>`;
    }
    out += `<pattern id="g${a}" width="120" height="40" patternUnits="userSpaceOnUse" ${turn}><g fill="none" stroke="#04181c">${lines}</g></pattern>`;
  }
  return out;
}

export type Kind = "plain" | "code" | "kept";
// front, side, the two slopes of the roof
const WOODS: Record<Kind, [string, string, string, string]> = {
  plain: ["w", "d", "r", "q"],
  code: ["y", "z", "y", "z"],
  kept: ["b", "c", "b", "c"],
};

export type House = {
  x: number;
  y: number;
  w: number;
  h: number;
  kind?: Kind;
  /** a ridge from front to back, or a point over a tower */
  roof?: "ridge" | "point" | "flat";
  door?: boolean;
  /** an arch one walks through, in place of the door */
  arch?: boolean;
  /** rows and columns of windows, or none; by default as many as fit */
  windows?: [number, number];
};

/** what a house hides of the things behind it */
export function silhouette({ x, y, w, h, roof = "ridge" }: House): Point[] {
  const depth = w * 0.42;
  const lift = depth * 0.3;
  const right: Point[] = [[x + w, y], [x + w + depth, y - lift], [x + w + depth, y - h - lift]];
  if (roof === "point") return [[x, y], ...right, [x + (w + depth) / 2, y - h - w * 0.95], [x, y - h]];
  if (roof === "flat") return [[x, y], ...right, [x + depth, y - h - lift], [x, y - h]];
  return [[x, y], ...right, [x + w / 2 + depth, y - h - w * 0.42 - lift], [x + w / 2, y - h - w * 0.42], [x, y - h]];
}

/** whether two convex shapes touch, or come nearer than the margin */
export function touch(a: readonly Point[], b: readonly Point[], margin = 0): boolean {
  for (const shape of [a, b]) {
    for (let i = 0; i < shape.length; i++) {
      const [[px, py], [qx, qy]] = [shape[i]!, shape[(i + 1) % shape.length]!];
      const long = Math.hypot(qx - px, qy - py) || 1;
      const across = ([x, y]: Point) => ((x - px) * (qy - py) - (y - py) * (qx - px)) / long;
      const [s, t] = [a.map(across), b.map(across)];
      if (Math.max(...s) + margin <= Math.min(...t) || Math.max(...t) + margin <= Math.min(...s)) return false;
    }
  }
  return true;
}

/** houses in the order given, the nearest last: a window or a door that a
 *  nearer house would cut in two is not made */
export function town(rnd: () => number, houses: readonly House[]): string[] {
  const shapes = houses.map(silhouette);
  return houses.map((at, i) => house(rnd, at, (hole) => shapes.slice(i + 1).some((s) => touch(hole, s, 2))));
}

/** a house seen from its corner, standing on y with its front from x to x + w */
export function house(rnd: () => number, { x, y, w, h, kind = "plain", roof = "ridge", door, arch, windows }: House, hidden: (hole: Point[]) => boolean = () => false): string {
  const [front, side, slope, far] = WOODS[kind];
  const depth = w * 0.42;
  const lift = depth * 0.3;
  const a = Math.floor(rnd() * 12);
  let o = piece(front, a, [[x, y], [x + w, y], [x + w, y - h], [x, y - h]]);
  o += piece(side, a + 5, [[x + w, y], [x + w + depth, y - lift], [x + w + depth, y - h - lift], [x + w, y - h]]);
  if (roof === "point") {
    const top: Point = [x + w / 2 + depth / 2, y - h - w * 0.95];
    o += piece(slope, a + 3, [[x - 3, y - h], top, [x + w, y - h]]);
    o += piece(far, a + 8, [[x + w, y - h], top, [x + w + depth + 3, y - h - lift]]);
  } else if (roof === "ridge") {
    const rise = w * 0.42;
    o += piece(front, a, [[x, y - h], [x + w / 2, y - h - rise], [x + w, y - h]]);
    o += piece(slope, a + 3, [[x + w / 2 - 1, y - h - rise - 1], [x + w + 3, y - h + 3], [x + w + depth + 3, y - h - lift + 3], [x + w / 2 + depth, y - h - rise - lift - 1]]);
  } else {
    o += piece(slope, a + 3, [[x, y - h], [x + w, y - h], [x + w + depth, y - h - lift], [x + depth, y - h - lift]]);
  }
  const tower = roof === "point";
  const cols = windows?.[1] ?? (tower ? 1 : 2);
  const rows = windows?.[0] ?? Math.max(1, Math.floor(h / 46));
  const size = w * (cols > 2 ? 0.13 : 0.17);
  const open = door || arch;
  for (let r = 0; r < rows; r++) {
    const top = y - h + 16 + r * 42;
    if (top + size * 1.5 > y - (open ? w * 0.5 : 4)) break;
    for (let i = 0; i < cols; i++) {
      if (!windows && rnd() <= 0.12) continue;
      const left = cols === 1 ? x + (w - size) / 2 : x + w * 0.2 + ((w * 0.6 - size) * i) / (cols - 1);
      const hole: Point[] = [[left, top], [left + size, top], [left + size, top + size * 1.5], [left, top + size * 1.5]];
      if (!hidden(hole)) o += piece("i", a + 2, hole);
    }
  }
  if (arch) {
    const [aw, ah] = [w * 0.46, w * 0.3];
    const left = x + (w - aw) / 2;
    o += piece("i", a + 2, `M${pair(left, y)}v${n(-ah)}a${n(aw / 2)} ${n(aw / 2)} 0 0 1 ${n(aw)} 0v${n(ah)}z`);
  } else if (door) {
    const dw = w * 0.2;
    const left = x + (w - dw) / 2;
    const hole: Point[] = [[left, y], [left, y - w * 0.36], [left + dw, y - w * 0.36], [left + dw, y]];
    if (!hidden(hole)) o += piece("i", a + 2, hole);
  }
  return o;
}

/** where a house stood, once its joints are open */
export function footprint({ x, y, w, h }: House): string {
  const depth = w * 0.42;
  const lift = depth * 0.3;
  return `<path class="sh" d="${outline([[x, y], [x + w, y], [x + w + depth, y - lift], [x + w + depth, y - h - lift], [x + depth, y - h - lift], [x, y - h]])}"/>`;
}

export function cypress(x: number, y: number, h: number): string {
  const [w, up] = [h * 0.17, h * 0.35];
  const half = (s: number) => `M${pair(x, y)}Q${pair(x + s * w, y - up)} ${pair(x, y - h)}z`;
  return piece("t", 5, half(-1)) + piece("v", 7, half(1));
}

/** a ridge of land from x0 to x1, in slanting strips that reach down to the floor */
export function hill(wood: string, line: (x: number) => number, x0: number, x1: number, strip: number, floor: number, skew: number): string {
  let o = "";
  let i = 0;
  for (let x = x0; x < x1 + skew; x += strip, i++) {
    const top: Point[] = [];
    for (let u = 0; u <= 4; u++) top.push([x + (strip * u) / 4, line(x + (strip * u) / 4)]);
    o += piece(wood, i * 5 + 2, [...top, [x + strip - skew, floor], [x - skew, floor]]);
  }
  return o;
}

/** a field of triangles that covers a box: a sky, the land seen from above */
export function facets(rnd: () => number, box: [number, number, number, number], nx: number, ny: number, loose: number, wood: (i: number, j: number, half: number) => string, ragged = false): string {
  const [x0, y0, w, h] = box;
  const at: Point[] = [];
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      const [dx, dy] = [(rnd() - 0.5) * loose, (rnd() - 0.5) * loose * 0.8];
      at.push([x0 + (i / nx) * w + (i % nx ? dx : 0), y0 + (j / ny) * h + (j % ny || (j && ragged) ? dy : 0)]);
    }
  }
  let o = "";
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * (nx + 1) + i;
      const [a, b, c, d] = [at[k]!, at[k + 1]!, at[k + nx + 2]!, at[k + nx + 1]!];
      o += piece(wood(i, j, 0), i * 5 + j * 3, [a, b, c]) + piece(wood(i, j, 1), i * 7 + j * 4 + 5, [a, c, d]);
    }
  }
  return o;
}

/** a disc in six slices: the sun by day, the moon by night */
export function disc(wood: string, r: number): string {
  let o = "";
  for (let i = 0; i < 6; i++) {
    const [a, b] = [(i * Math.PI) / 3, ((i + 1) * Math.PI) / 3];
    const p = (t: number) => pair(r + r * Math.cos(t), r + r * Math.sin(t));
    o += piece(wood, i * 2, `M${n(r)} ${n(r)}L${p(a)}A${r} ${r} 0 0 1 ${p(b)}z`);
  }
  return o;
}
