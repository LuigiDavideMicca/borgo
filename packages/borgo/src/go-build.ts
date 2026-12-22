// the environment every `go build` of borgo's runs in. -tags nodynamic is
// added to the tags GOFLAGS already names: package borgo/imagecodec runs its
// AVIF and WebP codecs inside the binary, and without the tag the libraries it
// builds on would look for a libavif or libwebp of the host first - which
// links a linux binary to the C library, and it is no longer one static file.
// An app that does not import the package builds exactly as before.
export const GO_BUILD_TAGS = ["nodynamic"];

// And without the symbol table and the debugger's information: a third of the
// file, read by delve and by nothing that runs. A panic names its functions,
// files and lines as before - those are the runtime's own tables, and stay.
// borgo dev keeps them, for a debugger to attach to; -ldflags of the app's own
// in GOFLAGS is the app's word on it, and an empty one, -ldflags=, keeps them too
export function goBuildEnv(
  env: Record<string, string | undefined> = process.env,
  { symbols = false }: { symbols?: boolean } = {},
): Record<string, string | undefined> {
  const flags = (env.GOFLAGS ?? "").trim();
  const parts = flags ? flags.split(/\s+/) : [];
  const at = parts.findIndex((p) => /^--?tags=/.test(p));
  if (at >= 0) {
    const [flag, value = ""] = parts[at]!.split(/=(.*)/s);
    const tags = value.split(",").filter(Boolean);
    for (const tag of GO_BUILD_TAGS) if (!tags.includes(tag)) tags.push(tag);
    parts[at] = `${flag}=${tags.join(",")}`;
  } else {
    parts.push(`-tags=${GO_BUILD_TAGS.join(",")}`);
  }
  if (!symbols && !/(^|[\s'"])--?ldflags(=|\s|$)/.test(flags)) parts.push("-ldflags=-s");
  return { ...env, GOFLAGS: parts.join(" ") };
}

// said before anything is run: a spawn of a missing tool throws, and the
// stack it left named borgo's own source
export const GO_MISSING = "go is not on PATH: borgo builds the app's Go side with it - https://go.dev/dl, and borgo doctor checks the rest";
export const hasGo = (): boolean => Bun.which("go", { PATH: process.env.PATH ?? "" }) !== null;
