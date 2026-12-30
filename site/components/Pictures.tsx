import { Cut } from "@/components/Scene";
import { cypress, disc, facets, footprint, hill, house, piece, seeded, town, type House } from "@/lib/inlay";

// The pictures at the head of "New in 2.0" and of "Intarsio", cut by the same
// saw as the village (lib/inlay.ts). They need <Grain /> on the page.

/** the workshop of the village, with two houses on their way out of it */
const WORKSHOP = (() => {
  const rnd = seeded(2020);
  // the land falls away before it reaches the words, which stand to the left
  const fall = (x: number, by: number) => by / (1 + Math.exp((x - 20) / 26));
  let o = hill("m", (x) => 330 - 70 * Math.sin(x / 260 + 0.6) + fall(x, 330), -160, 1500, 150, 900, 150);
  o += hill("n", (x) => 430 - 26 * Math.sin(x / 300) + fall(x, 220), -160, 1500, 130, 900, 120);
  const back: House[] = [
    { x: 96, y: 440, w: 62, h: 170, roof: "point", windows: [2, 1] },
    { x: 190, y: 446, w: 196, h: 128, arch: true, windows: [0, 0] },
    { x: 452, y: 440, w: 66, h: 74, windows: [1, 2] },
  ];
  o += cypress(66, 446, 150) + town(rnd, back).join("") + cypress(566, 446, 128) + cypress(592, 452, 92);
  o += hill("k", (x) => 486 + 12 * Math.sin(x / 220) + fall(x, 100), -1500, 1500, 131, 900, 130);
  for (const [at, wood] of [[{ x: 176, y: 560, w: 84, h: 72, kind: "code", door: true }, "y"], [{ x: 372, y: 566, w: 78, h: 64, kind: "kept", windows: [1, 2] }, "b"]] as Array<[House, string]>) {
    o += `${footprint(at)}<g class="out ${wood === "y" ? "o1" : "o2"}">${house(rnd, at)}</g>`;
  }
  return o;
})();

const SUN = disc("u", 60);

export const Workshop = () => (
  <div className="head-art" data-light="" aria-hidden="true">
    <Cut html={SUN} box="0 0 120 120" className="head-sun" />
    <Cut html={WORKSHOP} box="0 0 680 620" className="head-land" fit="xMidYMax meet" />
  </div>
);

/** a finished panel, one piece cut for it, and the place it goes into */
const PANEL = (() => {
  const rnd = seeded(77);
  const woods = ["n", "m", "k", "n", "m"];
  let o = piece("d", 2, [[14, 14], [606, 14], [606, 486], [14, 486]]);
  o += facets(rnd, [34, 34, 552, 432], 7, 5, 34, (i, j) => (j < 2 ? "s" : woods[(i * 3 + j) % 5]!));
  const homes: House[] = [
    { x: 92, y: 398, w: 74, h: 150, roof: "point", windows: [2, 1] },
    { x: 214, y: 410, w: 92, h: 86, door: true },
    { x: 474, y: 404, w: 62, h: 74, kind: "kept", windows: [1, 2] },
  ];
  o += town(rnd, homes).join("") + cypress(196, 412, 120);
  const at: House = { x: 352, y: 414, w: 80, h: 82 };
  // the hole, in the wood under the panel, and the piece on its way to it
  const [x, y, w, h] = [at.x, at.y, at.w, at.h];
  const [depth, lift, rise] = [w * 0.42, w * 0.126, w * 0.42];
  const hole = `M${x} ${y}h${w}l${depth} ${-lift}v${-h}l${-w / 2} ${-rise}l${-depth} ${lift}L${x} ${y - h}z`;
  o += `<path class="hole" d="${hole}"/>`;
  o += `<g class="out o3">${house(seeded(5), { ...at, kind: "code", door: true })}</g>`;
  return o;
})();

export const Panel = () => (
  <div className="head-art panel" data-light="" aria-hidden="true">
    <Cut html={PANEL} box="0 -60 620 560" className="head-land" fit="xMidYMid meet" />
  </div>
);
