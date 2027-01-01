import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({
  url: "https://app.test/a",
  settings: { disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true },
});
const { attachDevChannel } = await import("../src/dev-client");
// the stand-in below is put back as it was: unregister takes away only what happy-dom put there
const eventSource = Object.getOwnPropertyDescriptor(globalThis, "EventSource");
afterAll(async () => {
  if (eventSource) Object.defineProperty(globalThis, "EventSource", eventSource);
  else delete (globalThis as { EventSource?: unknown }).EventSource;
  await GlobalRegistrator.unregister();
});

// the time was written over the whole query: a font's stylesheet came back
// without the family it was asked for, at the first edit of any style
test("a style edit reloads the app's stylesheets and leaves another origin's alone", () => {
  let channel!: { onmessage: (event: { data: string }) => void };
  (globalThis as { EventSource?: unknown }).EventSource = class {
    constructor() {
      channel = this as never;
    }
    close() {}
  };
  const font = "https://fonts.example/css2?family=Inter:wght@400;700&display=swap";
  document.head.innerHTML = `<link rel="stylesheet" href="/assets/style.css?v=2"><link rel="stylesheet" href="${font.replaceAll("&", "&amp;")}">`;
  attachDevChannel({ routes: [], entries: false, current: () => null, seq: () => 0, fetchProps: null as never, show: () => {}, shown: null as never, reframe: () => false });
  channel.onmessage({ data: JSON.stringify({ type: "css" }) });
  const [own, other] = [...document.querySelectorAll("link")].map((l) => l.href);
  expect(own).toMatch(/^https:\/\/app\.test\/assets\/style\.css\?v=2&t=\d+$/);
  expect(other).toBe(font);
});
