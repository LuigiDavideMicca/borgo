// What borgo deploy push reads in the app's compose file before it sends it:
// the service that is the app and its port, the mounts whose data a release
// folder would lose, and what a preview copy would share with the site.

export type ComposeFacts = {
  // the service with build:, and the port it listens on in its container
  app: { service: string; containerPort: number } | null;
  // a writable mount whose source is a path beside the compose file: it would
  // be a folder of one release, empty in the next and deleted with it
  relativeBinds: string[];
  // what a second copy of this file would have in common with the first: a
  // volume or a container by a fixed name, a folder of the box, a file of
  // secrets by its path. Each as a line a person can find in the file
  shared: string[];
  // the file has parts this reading cannot follow (include:, extends:)
  opaque: string[];
};

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Dict) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

type Mount = { source: string; readOnly: boolean; kind: "named" | "absolute" | "relative" | "unknown" | "anonymous"; text: string };

// a path of the box, a path beside the file, or the name of a volume
function sourceKind(source: string): Mount["kind"] {
  if (source === "") return "anonymous";
  if (source.includes("$") || source.startsWith("~")) return "unknown";
  if (source.startsWith("/") || /^[A-Za-z]:[\\/]/.test(source)) return source.split(/[\\/]/).includes("..") ? "unknown" : "absolute";
  if (source.startsWith(".") || source.includes("/") || source.includes("\\")) return "relative";
  return "named";
}

function mountOf(entry: unknown): Mount | null {
  if (typeof entry === "string") {
    // source:target[:mode], as on the box, where no path has a colon
    const parts = entry.split(":");
    if (parts.length < 2) return { source: "", readOnly: false, kind: "anonymous", text: entry };
    const mode = parts.slice(2).join(":");
    return { source: parts[0]!, readOnly: /(^|,)ro(,|$)/.test(mode), kind: sourceKind(parts[0]!), text: entry };
  }
  const d = dict(entry);
  if (!d) return null;
  const type = typeof d.type === "string" ? d.type : "volume";
  const source = typeof d.source === "string" ? d.source : "";
  const text = `${type} ${source || "(no source)"} -> ${String(d.target ?? "?")}`;
  if (type === "tmpfs") return { source: "", readOnly: false, kind: "anonymous", text };
  const readOnly = d.read_only === true;
  if (type === "bind") return { source, readOnly, kind: sourceKind(source) === "named" ? "relative" : sourceKind(source), text };
  return { source, readOnly, kind: source === "" ? "anonymous" : source.includes("$") ? "unknown" : "named", text };
}

function portOf(entry: unknown): number | null {
  if (typeof entry === "number") return entry;
  if (typeof entry === "string") {
    const m = /(?:^|:)([0-9]{1,5})(?:-[0-9]{1,5})?(?:\/(?:tcp|udp))?$/.exec(entry.trim());
    return m ? Number(m[1]) : null;
  }
  const d = dict(entry);
  if (d && (typeof d.target === "number" || /^[0-9]{1,5}$/.test(String(d.target)))) return Number(d.target);
  return null;
}

export function composeFacts(text: string): ComposeFacts {
  const facts: ComposeFacts = { app: null, relativeBinds: [], shared: [], opaque: [] };
  let doc: Dict | null;
  try {
    doc = dict(Bun.YAML.parse(text));
  } catch {
    doc = null;
  }
  if (!doc) {
    facts.opaque.push("the file is not YAML this command can read");
    return facts;
  }
  if (doc.include !== undefined) facts.opaque.push("include: brings in files this command does not read");
  const services = dict(doc.services) ?? {};
  for (const [name, raw] of Object.entries(services)) {
    const service = dict(raw);
    if (!service) continue;
    if (service.extends !== undefined) facts.opaque.push(`services.${name}.extends takes settings from elsewhere`);
    if (service.build !== undefined && facts.app === null && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) {
      const port = list(service.ports).map(portOf).find((p) => p !== null && p > 0 && p < 65536);
      if (port) facts.app = { service: name, containerPort: port };
    }
    if (typeof service.container_name === "string") facts.shared.push(`services.${name}.container_name: ${service.container_name} - a container's name is the box's, and two cannot have it`);
    if (service.volumes_from !== undefined) facts.shared.push(`services.${name}.volumes_from mounts another container's volumes`);
    for (const entry of list(service.env_file)) {
      const path = typeof entry === "string" ? entry : String(dict(entry)?.path ?? "");
      if (path.startsWith("/") || path.startsWith("~") || path.includes("$") || path.split("/").includes("..")) {
        facts.shared.push(`services.${name}.env_file: ${path} - a file of the box, the same for the site and the copy`);
      }
    }
    for (const entry of list(service.volumes)) {
      const mount = mountOf(entry);
      if (!mount) continue;
      const where = `services.${name}.volumes: ${mount.text}`;
      if (mount.kind === "relative" && !mount.readOnly) facts.relativeBinds.push(where);
      if (mount.kind === "unknown") {
        facts.shared.push(`${where} - a source this command cannot place`);
        if (!mount.readOnly) facts.relativeBinds.push(where);
      }
      if (mount.kind === "absolute" && !mount.readOnly) facts.shared.push(`${where} - a folder of the box, the same for the site and the copy`);
    }
  }
  for (const [name, raw] of Object.entries(dict(doc.volumes) ?? {})) {
    const volume = dict(raw);
    if (!volume) continue;
    if (volume.external !== undefined && volume.external !== false) facts.shared.push(`volumes.${name}.external - a volume made outside the project is the same for every project`);
    if (volume.name !== undefined) facts.shared.push(`volumes.${name}.name: ${String(volume.name)} - a volume by a fixed name is the same for every project`);
    const driverOpts = dict(volume.driver_opts);
    if (driverOpts && driverOpts.device !== undefined) facts.shared.push(`volumes.${name}.driver_opts.device: ${String(driverOpts.device)} - a place of the box, the same for every project`);
  }
  return facts;
}

// the service of the compose file that is the app, and the port it listens
// on in its container
export function composeService(text: string): { service: string; containerPort: number } | null {
  return composeFacts(text).app;
}
