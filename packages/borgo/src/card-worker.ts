// The drawing of a card, off the render service's thread: satori and resvg
// are synchronous for as long as a card takes, and a page waiting behind
// them waited for every card in the queue.
declare const self: Worker;

type Paths = { satori: string; resvg: string; wasm: string };
type Job = {
  id: number;
  paths: Paths;
  // tests: a slow load, which a restarted worker can have on a busy machine
  loadDelay?: number;
  tree: unknown;
  width: number;
  height: number;
  fonts: Array<{ key: string; name: string; data: Uint8Array; weight: number; style: string }>;
};

type Renderer = { satori: (element: unknown, options: Record<string, unknown>) => Promise<string>; png: (svg: string) => Uint8Array };

let renderer: Promise<Renderer> | null = null;
// one object per font file: satori parses a font once per object it is handed
const fonts = new Map<string, { name: string; data: Uint8Array; weight: number; style: string }>();

async function load(paths: Paths): Promise<Renderer> {
  const satoriModule = (await import(paths.satori)) as { default: unknown };
  // the cjs build, which require.resolve names, arrives as { default: { default } }
  const satori = typeof satoriModule.default === "function" ? satoriModule.default : (satoriModule.default as { default: unknown }).default;
  if (typeof satori !== "function") throw new Error(`satori at ${paths.satori} exports no function`);
  const resvg = (await import(paths.resvg)) as {
    initWasm: (wasm: Uint8Array) => Promise<void>;
    Resvg: new (svg: string, options?: Record<string, unknown>) => { render(): { asPng(): Uint8Array } };
  };
  await resvg.initWasm(new Uint8Array(await Bun.file(paths.wasm).arrayBuffer()));
  return {
    satori: satori as Renderer["satori"],
    png: (svg) => new resvg.Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng(),
  };
}

self.onmessage = async (event: MessageEvent<Job>) => {
  const job = event.data;
  try {
    renderer ??= Bun.sleep(job.loadDelay ?? 0).then(() => load(job.paths));
    renderer.catch(() => (renderer = null));
    const r = await renderer;
    // the clock of the draw starts here: a worker started afresh loads satori and the wasm first
    self.postMessage({ id: job.id, started: true });
    const faces = job.fonts.map(({ key, ...font }) => {
      const key2 = `${key}|${font.name}|${font.weight}|${font.style}`;
      if (!fonts.has(key2)) fonts.set(key2, font);
      return fonts.get(key2)!;
    });
    const svg = await r.satori(job.tree, { width: job.width, height: job.height, fonts: faces });
    const png = r.png(svg);
    self.postMessage({ id: job.id, png }, [png.buffer as ArrayBuffer]);
  } catch (error) {
    self.postMessage({ id: job.id, error: (error as Error)?.message ?? String(error) });
  }
};
