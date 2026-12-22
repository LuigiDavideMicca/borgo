// the environment every `go build` of borgo's runs in. -tags nodynamic is
// added to the tags GOFLAGS already names: package borgo/imagecodec runs its
// AVIF and WebP codecs inside the binary, and without the tag the libraries it
// builds on would look for a libavif or libwebp of the host first - which
// links a linux binary to the C library, and it is no longer one static file.
// An app that does not import the package builds exactly as before.
export const GO_BUILD_TAGS = ["nodynamic"];

export function goBuildEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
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
  return { ...env, GOFLAGS: parts.join(" ") };
}

// the build of the app's binary. Without DWARF, which only a debugger reads:
// a quarter of the file, and of the image it is copied to. The symbol table
// stays, and a panic's trace never needed either. An app that names its own
// -ldflags in GOFLAGS keeps them: a flag given here would replace them
export function goBuildCommand(out: string, env: Record<string, string | undefined> = process.env): string[] {
  const own = /(^|[\s'"])--?ldflags=/.test(env.GOFLAGS ?? "");
  return ["go", "build", ...(own ? [] : ["-ldflags=-w"]), "-o", out, "."];
}

// said before anything is run: a spawn of a missing tool throws, and the
// stack it left named borgo's own source
export const GO_MISSING = "go is not on PATH: borgo builds the app's Go side with it - https://go.dev/dl, and borgo doctor checks the rest";
export const hasGo = (): boolean => Bun.which("go", { PATH: process.env.PATH ?? "" }) !== null;
