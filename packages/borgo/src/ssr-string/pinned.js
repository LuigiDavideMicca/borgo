// The react versions borgo's renderer was compared with react-dom/server on (test/ssr-string, and the scheduled
// react-release job of .github/workflows/ci.yml): one line per version, added when that job is green. Its own
// small module, so that asking "is this react one of them" does not load the renderer.
export const PINNED_REACT = ["19.3.1"];
export const pinReason = (version) =>
  PINNED_REACT.includes(version) ? null : "react " + version + " is not one of the versions it was checked against (" + PINNED_REACT.join(", ") + ")";
