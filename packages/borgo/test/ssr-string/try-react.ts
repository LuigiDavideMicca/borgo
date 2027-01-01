// BORGO_SSR_TRY_REACT=1, which the scheduled react-release job sets: the react installed is taken for one of the
// pinned versions, in this process alone. The renderer turns itself off on any other react, so without this the
// job would compare react-dom/server with itself and say nothing about the renderer. That the pin does leave it
// off is boot.test.ts's to say, on a version nobody publishes. Loaded with --preload by what run.ts starts
import { version } from "react";
// @ts-ignore javascript
import { PINNED_REACT } from "../../src/ssr-string/pinned.js";

if (process.env.BORGO_SSR_TRY_REACT === "1" && !PINNED_REACT.includes(version)) PINNED_REACT.push(version);
