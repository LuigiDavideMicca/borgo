// The village of the crest, opened out into a panorama. It is one inline svg
// and no script: public/phase.js sets the hour on <html>, and the stylesheet
// turns that into a sky, a sun or a moon on its arc, lit windows and the
// hands of the clock.

type House = {
  x: number;
  w: number;
  h: number;
  wall: string;
  roof: string;
  // windows as [dx, dy] from the top-left corner of the wall
  win?: Array<[number, number]>;
  door?: number;
  chimney?: number;
  far?: boolean;
};

const GROUND = 438;

const WALLS = ["#F1E4CC", "#EFDFC5", "#F5EBD8", "#EAD8BA", "#F3DEC4"];
const ROOFS = ["#C06B45", "#B4603C", "#CB7850", "#A9583A"];

// back row first: smaller, paler, higher on the hill
const HOUSES: House[] = [
  { x: 392, w: 74, h: 62, wall: WALLS[3], roof: ROOFS[1], win: [[14, 18], [44, 18]], far: true },
  { x: 498, w: 62, h: 78, wall: WALLS[2], roof: ROOFS[3], win: [[12, 20], [36, 20], [24, 48]], far: true },
  { x: 596, w: 70, h: 58, wall: WALLS[0], roof: ROOFS[0], win: [[14, 18], [42, 18]], far: true },
  { x: 792, w: 76, h: 70, wall: WALLS[4], roof: ROOFS[1], win: [[14, 20], [46, 20]], far: true },
  { x: 902, w: 60, h: 84, wall: WALLS[2], roof: ROOFS[2], win: [[11, 22], [35, 22], [23, 52]], far: true },
  { x: 990, w: 72, h: 56, wall: WALLS[3], roof: ROOFS[3], win: [[14, 18], [44, 18]], far: true },

  { x: 300, w: 96, h: 84, wall: WALLS[0], roof: ROOFS[0], win: [[16, 22], [62, 22]], door: 40, chimney: 70 },
  { x: 426, w: 84, h: 104, wall: WALLS[1], roof: ROOFS[1], win: [[14, 24], [52, 24], [14, 62]], door: 50 },
  { x: 538, w: 100, h: 76, wall: WALLS[2], roof: ROOFS[2], win: [[18, 22], [64, 22]], door: 42 },
  { x: 764, w: 92, h: 92, wall: WALLS[4], roof: ROOFS[0], win: [[16, 24], [58, 24], [58, 58]], door: 22, chimney: 18 },
  { x: 884, w: 108, h: 74, wall: WALLS[1], roof: ROOFS[3], win: [[18, 22], [48, 22], [78, 22]], door: 46 },
  { x: 1018, w: 86, h: 96, wall: WALLS[0], roof: ROOFS[1], win: [[16, 24], [54, 24], [16, 60]], door: 50, chimney: 62 },
];

const CYPRESSES: Array<[number, number, number]> = [
  [236, 60, 15],
  [268, 44, 12],
  [1140, 66, 16],
  [1176, 48, 13],
  [1214, 38, 11],
  [684, 40, 11],
];

function Home({ h, lit }: { h: House; lit?: boolean }) {
  const base = h.far ? GROUND - 26 : GROUND;
  const top = base - h.h;
  const rise = Math.round(h.w * 0.34);
  if (lit) {
    return (
      <>
        {(h.win ?? []).map(([dx, dy], i) => (
          <rect key={i} x={h.x + dx} y={top + dy} width={h.far ? 11 : 14} height={h.far ? 12 : 15} rx={2} className={`glow g${(i + h.x) % 4}`} />
        ))}
      </>
    );
  }
  return (
    <g opacity={h.far ? 0.82 : 1}>
      {h.chimney !== undefined && <rect x={h.x + h.chimney} y={top - rise + 4} width={10} height={rise} fill="#B98A6A" />}
      <rect x={h.x} y={top} width={h.w} height={h.h} fill={h.wall} />
      <path d={`M${h.x - 7} ${top + 2} L${h.x + h.w / 2} ${top - rise} L${h.x + h.w + 7} ${top + 2} Z`} fill={h.roof} />
      <rect x={h.x} y={top + 2} width={h.w} height={5} fill="#000" opacity={0.06} />
      {(h.win ?? []).map(([dx, dy], i) => (
        <rect key={i} x={h.x + dx} y={top + dy} width={h.far ? 11 : 14} height={h.far ? 12 : 15} rx={2} fill="#7A5643" />
      ))}
      {h.door !== undefined && (
        <path d={`M${h.x + h.door} ${base} V${base - 26} a10 10 0 0 1 20 0 V${base} Z`} fill="#7A5643" />
      )}
    </g>
  );
}

export function Scene() {
  return (
    <svg className="scene" viewBox="0 0 1440 560" preserveAspectRatio="xMidYMax slice" role="img" aria-label="A small Italian village: a bell tower, houses with terracotta roofs, cypresses and hills, under the sky of your own hour">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="sky-top" />
          <stop offset="0.62" className="sky-mid" />
          <stop offset="1" className="sky-low" />
        </linearGradient>
        <radialGradient id="halo">
          <stop offset="0" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="fade-0" />
          <stop offset="1" className="fade-1" />
        </linearGradient>
      </defs>

      <rect width="1440" height="560" fill="url(#sky)" />

      <g className="stars" fill="#fff">
        {STARS.map(([x, y, r], i) => (
          <circle key={i} cx={x} cy={y} r={r} className={`star s${i % 3}`} />
        ))}
      </g>

      <g className="orb">
        <circle r="92" fill="url(#halo)" />
        <circle r="30" className="orb-disc" />
        <circle r="30" className="orb-shade" cx="13" cy="-9" />
      </g>

      <g className="clouds" fill="#fff">
        <g className="cloud c1">
          <ellipse cx="0" cy="0" rx="62" ry="20" />
          <ellipse cx="44" cy="-14" rx="42" ry="20" />
          <ellipse cx="-38" cy="-8" rx="30" ry="14" />
        </g>
        <g className="cloud c2">
          <ellipse cx="0" cy="0" rx="46" ry="15" />
          <ellipse cx="30" cy="-10" rx="30" ry="14" />
        </g>
        <g className="cloud c3">
          <ellipse cx="0" cy="0" rx="74" ry="22" />
          <ellipse cx="-50" cy="-10" rx="38" ry="16" />
          <ellipse cx="46" cy="-16" rx="44" ry="20" />
        </g>
      </g>

      <g className="birds" fill="none" stroke="#5C5346" strokeWidth="2.2" strokeLinecap="round">
        <path d="M0 0 q7 -7 14 0 q7 -7 14 0" />
        <path d="M38 14 q5 -5 10 0 q5 -5 10 0" />
        <path d="M-26 20 q5 -5 10 0 q5 -5 10 0" />
      </g>

      <g className="land">
        <path d="M0 400 C 180 300 360 300 540 360 C 720 420 900 330 1080 320 C 1240 312 1360 350 1440 380 V560 H0 Z" fill="#B9CCAA" />
        <path d="M0 440 C 160 380 320 372 520 404 C 760 442 980 380 1180 372 C 1300 368 1390 392 1440 408 V560 H0 Z" fill="#A9BF9B" />

        {HOUSES.filter((h) => h.far).map((h) => (
          <Home key={h.x} h={h} />
        ))}

        <path d="M150 452 C 380 398 1060 398 1300 452 V560 H150 Z" fill="#9DB48F" />

        {/* the campanile */}
        <g>
          <rect x="676" y="188" width="56" height="250" fill="#F5EBD8" />
          <rect x="676" y="188" width="14" height="250" fill="#000" opacity="0.05" />
          <path d="M666 192 L704 132 L742 192 Z" fill="#C06B45" />
          <rect x="702" y="112" width="4" height="24" fill="#7A5643" />
          <path d="M706 113 l22 7 l-22 7 Z" className="flag" />
          <path d="M692 246 V224 a12 12 0 0 1 24 0 V246 Z" fill="#7A5643" />
          <path d="M699 244 q5 -14 10 0 Z" fill="#E0B15A" className="bell" />
          <rect x="670" y="256" width="68" height="10" fill="#E2D2B6" />
          <circle cx="704" cy="304" r="15" fill="#F9F3E6" stroke="#7A5643" strokeWidth="3.5" />
          <g className="hands" stroke="#7A5643" strokeLinecap="round">
            <path d="M704 304 V295" strokeWidth="3.2" className="hand-h" />
            <path d="M704 304 V292" strokeWidth="2" className="hand-m" />
          </g>
          <path d="M693 438 V382 a11 11 0 0 1 22 0 V438 Z" fill="#7A5643" />
        </g>

        {HOUSES.filter((h) => !h.far).map((h) => (
          <Home key={h.x} h={h} />
        ))}

        <g className="smoke" fill="#fff">
          <circle cx="375" cy="318" r="7" className="puff p1" />
          <circle cx="375" cy="318" r="9" className="puff p2" />
          <circle cx="375" cy="318" r="11" className="puff p3" />
        </g>

        {CYPRESSES.map(([x, h, r]) => (
          <g key={x}>
            <rect x={x - 3} y={GROUND - 4} width={6} height={14} fill="#6B5138" />
            <ellipse cx={x} cy={GROUND - h} rx={r} ry={h} fill="#5F7D54" />
            <ellipse cx={x - r * 0.3} cy={GROUND - h} rx={r * 0.5} ry={h * 0.9} fill="#6C8B60" opacity="0.6" />
          </g>
        ))}

        {/* the lane out of the village, and the meadow it crosses */}
        <path d="M0 470 C 300 428 1140 428 1440 470 V560 H0 Z" fill="#8CA97F" />
        <path d="M690 440 H718 C 734 480 790 520 880 560 H520 C 620 520 672 480 690 440 Z" fill="#E7D7BC" />
        <path d="M0 512 C 360 478 1080 478 1440 512 V560 H0 Z" fill="#7F9D72" opacity="0.55" />
      </g>

      <rect width="1440" height="560" className="tint" />

      <g className="lights">
        {HOUSES.map((h) => (
          <Home key={h.x} h={h} lit />
        ))}
        <path d="M692 246 V224 a12 12 0 0 1 24 0 V246 Z" className="glow g1" />
      </g>

      <rect y="430" width="1440" height="130" fill="url(#fade)" />
    </svg>
  );
}

// fixed, so the server and the browser draw the same sky
const STARS: Array<[number, number, number]> = [[20,307,1.2], [315,274,1.4], [481,278,1.6], [780,266,1.5], [1163,191,1.2], [1011,269,0.9], [977,230,1.7], [1150,171,1.4], [1312,267,1.5], [828,305,1.7], [541,207,1.7], [485,176,1.2], [620,200,1.7], [800,274,1.7], [102,196,1.4], [732,222,1.1], [1293,159,1.2], [502,263,1.7], [741,178,1.3], [417,212,1.3], [486,240,1.5], [347,304,1.3], [1228,258,1.5], [743,236,1.5], [1335,217,1.5], [372,250,1.2], [483,217,1.6], [1249,169,1.6], [129,219,1], [129,319,1.1], [905,175,1.3], [850,173,1.7], [1258,301,1.7], [1291,279,1.1], [35,192,1], [22,255,1.1], [1058,233,1.5], [353,300,1.1], [544,302,1], [705,151,1.7], [912,307,0.9], [1280,182,1.8], [811,265,1.1], [332,186,1.4], [93,281,1.5], [1020,235,0.9]];
