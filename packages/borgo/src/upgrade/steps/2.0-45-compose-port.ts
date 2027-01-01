// Since 2.0 the compose file borgo writes publishes the app on this machine
// alone ("127.0.0.1:3000:3000"); 1.x wrote "3000:3000", every interface. A
// file already in an app is the app's: nothing rewrites it, and an upgrade
// changes nothing of who reaches the port. But it is the one place where a
// 1.x default left an app reachable around its proxy, so each such line is
// named, and the question stays pending until --confirm.
//
// Every way compose has to publish on every address is read, not the one
// 1.x wrote alone: no address ("3000:3000", a bare "3000", a range, a port
// from a variable), the address of all ("0.0.0.0:", "[::]:"), and the long
// form with no host_ip. An entry that cannot be judged from the text - the
// address is a variable, a flow mapping, an alias - is named as that, never
// passed in silence: silence reads as "fine".
import type { Finding, Step } from "../../upgrade";

export type PublishedPort = { line: number; mapping: string; every: boolean };

const unquote = (text: string): string => text.trim().replace(/^(["'])(.*)\1$/, "$2");
// the address of all, however it is spelled: 0.0.0.0, ::, [::0],
// 0:0:0:0:0:0:0:0 - an IPv6 address of zeros alone
const isAll = (address: string): boolean => {
  const bare = address.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  // the last pattern: 0.0.0.0 written inside an IPv6 address, mapped (::ffff:0.0.0.0, ::ffff:0:0) or compatible (::0.0.0.0)
  return bare === "" || bare === "*" || bare === "0.0.0.0" || (bare.includes(":") && /^[0:]+$/.test(bare)) || /^[0:]*:(ffff:)?(0\.0\.0\.0|0+:0+)$/.test(bare);
};

// a line longer than this is not read: nobody writes one, and what reads a
// line here must not cost more than its length on a file made to hurt
const MAX_LINE = 2000;

// what is printed of the file: no control or escape character reaches the
// terminal of whoever runs the upgrade, and no more than a line of it
const shown = (text: string): string => {
  // and the controls that reorder or hide text on a terminal
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "").trim();
  return clean.length > 120 ? clean.slice(0, 117) + "..." : clean;
};

// a { or } that is not of a ${VAR}: a flow mapping, which is not read. By
// hand, one pass: a pattern over ${...} was quadratic on "${${${..."
function hasBrace(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "}") return true;
    if (ch !== "{") continue;
    if (i === 0 || text[i - 1] !== "$") return true;
    const close = text.indexOf("}", i);
    if (close < 0) return true;
    i = close;
  }
  return false;
}

// the parts of a short entry between its colons, a ${VAR:-x} and an [ipv6]
// each kept whole
function parts(entry: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let part = "";
  for (let i = 0; i < entry.length; i++) {
    const ch = entry[i]!;
    if (ch === "{" || ch === "[") depth++;
    if (ch === "}" || ch === "]") depth = Math.max(0, depth - 1);
    if (ch === ":" && depth === 0) {
      out.push(part);
      part = "";
    } else part += ch;
  }
  out.push(part);
  return out;
}

// true: on every interface. false: on an address of its own. null: the
// text does not say
function shortForm(entry: string): boolean | null {
  const port = /^(\d+(-\d+)?|\$\{[^}]*\}|\$\w+)$/;
  const bare = entry.replace(/\/\w+$/, "");
  const p = parts(bare);
  const container = p[p.length - 1]!;
  if (p.length > 3 || !/^\d+(-\d+)?$/.test(container.startsWith("$") ? "0" : container) && !port.test(container)) return null;
  // one part: a container port, published on a port docker picks, on every
  // address - unless the whole entry is a variable, which may hold anything
  if (p.length === 1) return container.includes("$") ? null : true;
  if (!port.test(p[p.length - 2]!) && p[p.length - 2] !== "") return null;
  if (p.length === 2) return true;
  const address = p[0]!;
  if (isAll(address)) return true;
  if (address.includes("$")) return null;
  return false;
}

function longForm(fields: Record<string, string>): { mapping: string; every: boolean | null } {
  const mapping = [fields.published !== undefined ? `published ${fields.published}` : "", fields.target !== undefined ? `target ${fields.target}` : ""].filter(Boolean).join(", ");
  const address = fields.host_ip;
  if (address === undefined || isAll(address)) return { mapping, every: true };
  return { mapping, every: address.includes("$") ? null : false };
}

export function portsOnEveryInterface(text: string): PublishedPort[] {
  const found: PublishedPort[] = [];
  const add = (line: number, mapping: string, every: boolean | null) => {
    if (every !== false) found.push({ line, mapping: shown(mapping), every: every === true });
  };
  const short = (line: number, raw: string) => {
    const entry = unquote(raw);
    if (/^[{[*&!]/.test(raw.trim()) && !/^\[[0-9a-f:.]*\]:/i.test(entry)) return add(line, raw.trim(), null);
    add(line, entry, shortForm(entry));
  };
  const TOO_LONG = "\u0000";
  // a key YAML reads after undoing its escapes ("p\u006frts") is read as the
  // key it spells; one this command cannot undo is said, not passed over
  const ESCAPED = "\u0001";
  const plainKey = (line: string): string => {
    const quoted = /^(\s*(?:-\s+)?)"((?:[^"\\]|\\.)*)"(\s*:.*)$/.exec(line);
    if (!quoted || !quoted[2]!.includes("\\")) return line;
    try {
      return quoted[1]! + JSON.parse(`"${quoted[2]!.replace(/\\x([0-9a-fA-F]{2})/g, "\\u00$1")}"`) + quoted[3]!;
    } catch {
      return ESCAPED;
    }
  };
  // every break YAML 1.1 or 1.2 knows: a line this command does not see as
  // one is a ports entry it does not read
  const lines = text.split(/\r\n|[\n\r\u0085\u2028\u2029]/).map((line) => {
    if (line.length > MAX_LINE) return /^\s*(#|$)/.test(line.slice(0, 200)) && !line.trim().replace(/^#.*/, "") ? "" : TOO_LONG + line.length;
    return line.trimStart().startsWith("#") ? "" : plainKey(line.replace(/\s#.*$/, ""));
  });
  const tooLong = (i: number) => add(i + 1, `a line of ${lines[i]!.slice(1)} characters, which this command does not read`, null);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith(TOO_LONG)) {
      tooLong(i);
      continue;
    }
    // the container on the host's own network: no port is published, every
    // port the app opens is the host's
    if (line === ESCAPED) {
      add(i + 1, "a key with an escape, which this command does not read", null);
      continue;
    }
    // a complex key (? ports) has its value on another line
    if (/^\s*(-\s+)?\?(\s|$)/.test(line) && (line.includes("ports") || line.includes("network_mode") || line.includes("\\"))) {
      add(i + 1, line, null);
      continue;
    }
    // the two flow patterns start at the line's first brace and are tried
    // only where the word is: from every brace they cost the square of the line
    if (/^\s*(["']?)network_mode\1\s*:\s*(["']?)host\2\s*$/.test(line) || (line.includes("network_mode") && /^[^{]*\{.*network_mode["']?\s*:\s*["']?host\b/.test(line))) {
      add(i + 1, "network_mode: host", true);
      continue;
    }
    const key = /^(\s*)(["']?)ports\2\s*:\s*(.*)$/.exec(line);
    if (!key) {
      // ports inside a flow mapping - app: { image: x, ports: [...] } - is
      // compose all the same, and not read here
      if (line.includes("ports") && /^[^{]*\{.*\bports["']?\s*:/.test(line)) add(i + 1, line, null);
      continue;
    }
    const indent = key[1]!.length;
    const value = key[3]!.trim();
    if (value) {
      // on the line itself: a flow list of short entries, or what is not read
      const list = /^\[(.*)\]$/.exec(value);
      if (!list || hasBrace(list[1]!)) add(i + 1, list ? list[1]! : value, null);
      else for (const entry of list[1]!.split(",")) if (entry.trim()) short(i + 1, entry);
      continue;
    }
    // a block list: entries are the lines below, until one that is no deeper
    // than `ports:` and no entry
    let j = i + 1;
    while (j < lines.length) {
      const below = lines[j]!;
      if (!below.trim()) {
        j++;
        continue;
      }
      if (below.startsWith(TOO_LONG)) {
        tooLong(j);
        j++;
        continue;
      }
      const entry = /^(\s*)-\s*(.*)$/.exec(below);
      if (!entry || entry[1]!.length < indent) break;
      const at = j + 1;
      const first = entry[2]!.trim();
      const field = /^([a-z_]+):\s*(.*)$/.exec(first);
      j++;
      if (!field) {
        short(at, first);
        continue;
      }
      // the long form: this field and the ones below it, deeper than the dash
      const fields: Record<string, string> = { [field[1]!]: unquote(field[2]!) };
      while (j < lines.length) {
        const more = /^(\s*)([a-z_]+):\s*(.*)$/.exec(lines[j]!);
        if (!lines[j]!.trim()) {
          j++;
          continue;
        }
        if (!more || more[1]!.length <= entry[1]!.length) break;
        fields[more[2]!] = unquote(more[3]!);
        j++;
      }
      const long = longForm(fields);
      add(at, long.mapping, long.every);
    }
    i = j - 1;
  }
  return found;
}

// what stands beside an app and is no app: a proxy, whose ports are there to
// be reached, and a TURN relay, which has to have the host's network
const BESIDE = new Set([
  "caddy", "nginx", "traefik", "haproxy", "nginxinc/nginx-unprivileged", "nginxproxy/nginx-proxy", "jc21/nginx-proxy-manager", "envoyproxy/envoy", "cloudflare/cloudflared", "linuxserver/swag",
  "coturn/coturn", "instrumentisto/coturn", "processone/eturnal",
]);
// the repository an image names, with no registry, tag or digest
const repository = (image: string): string => {
  const names = image.replace(/@.*$/, "").split("/");
  if (names.length > 1 && /[.:]|^localhost$/.test(names[0]!)) names.shift();
  if (names.length === 2 && names[0] === "library") names.shift();
  return names.join("/").replace(/:[^:]*$/, "");
};

// The lines of the services that run one of those images, by the image written
// in the service itself. One that is built here, or whose image is a variable,
// an alias or any other, is the app's until a person says otherwise
function linesBeside(text: string): Set<number> {
  const beside = new Set<number>();
  const lines = text.split(/\r\n|[\n\r\u0085\u2028\u2029]/).map((line) => (line.length > MAX_LINE || line.trimStart().startsWith("#") ? "" : line.replace(/\s#.*$/, "")));
  const depth = (line: string) => line.length - line.trimStart().length;
  let inServices = false;
  let service = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    if (depth(line) === 0) {
      inServices = /^services\s*:\s*$/.test(line);
      service = -1;
      continue;
    }
    if (!inServices) continue;
    if (service < 0) service = depth(line);
    if (depth(line) !== service) continue;
    let end = i + 1;
    while (end < lines.length && (!lines[end]!.trim() || depth(lines[end]!) > service)) end++;
    const own = lines.slice(i + 1, end).filter((one) => one.trim());
    const fields = own.filter((one) => depth(one) === depth(own[0]!)).map((one) => one.trim());
    const images = fields.flatMap((one) => /^image\s*:\s*(.*)$/.exec(one)?.[1] ?? []);
    if (images.length === 1 && BESIDE.has(repository(unquote(images[0]!))) && !fields.some((one) => /^["']?(build|extends|<<)["']?\s*:/.test(one))) for (let at = i; at < end; at++) beside.add(at + 1);
    i = end - 1;
  }
  return beside;
}

const step: Step = {
  id: "2.0/compose-port",
  from: "1.0.0",
  to: "2.0.0",
  title: "The compose file borgo writes publishes the app on this machine alone",
  docs: "upgrading.md#cli-and-tooling",
  detect(app) {
    const found: Finding[] = [];
    for (const file of app.files((f) => /(^|\/)(docker-)?compose[^/]*\.ya?ml$/i.test(f))) {
      const text = app.read(file) ?? "";
      const beside = linesBeside(text);
      for (const { line, mapping, every } of portsOnEveryInterface(text)) {
        if (beside.has(line)) continue;
        const loopback = /^\d+:\d+(\/\w+)?$/.test(mapping) ? `"127.0.0.1:${mapping}"` : "the same entry with 127.0.0.1 as its address (host_ip: 127.0.0.1 in the long form)";
        found.push({
          file,
          line,
          manual: true,
          confirm: true,
          message: mapping === "network_mode: host"
            ? `${file} runs the container on the host's own network (network_mode: host): docker publishes nothing and stands in front of nothing, so every port the app opens is on every interface the app binds - the public port on all of them unless BORGO_HOST names one. ` +
              `The upgrade does not edit this file. With a proxy on the same machine: BORGO_HOST=127.0.0.1, or a published port on 127.0.0.1 in place of the host's network. Then: borgo upgrade --confirm 2.0/compose-port`
            : every
            ? `${file} publishes "${mapping}" on every interface of the host, as borgo 1.x wrote it; a port docker publishes that way is reachable past the host's firewall, around the proxy in front. ` +
              `The upgrade does not edit this file and nothing changes until you do. With a proxy on the same machine: ${loopback}, which is what borgo writes since 2.0. With no proxy, or one on another machine, the line is right as it is. Then: borgo upgrade --confirm 2.0/compose-port`
            : `${file}: could not tell from "${mapping}" which address this port is published on - a variable, an alias or a form this command does not read decides it. ` +
              `Published on every interface, a port is reachable past the host's firewall, around the proxy in front; borgo writes "127.0.0.1:3000:3000" since 2.0. Read the entry (docker compose config shows what it becomes), and then: borgo upgrade --confirm 2.0/compose-port`,
        });
      }
    }
    return found;
  },
};

export default step;
