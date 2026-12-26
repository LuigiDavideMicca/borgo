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
const ALL = new Set(["", "0.0.0.0", "::", "[::]", "*"]);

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
  if (ALL.has(address)) return true;
  if (address.includes("$")) return null;
  return false;
}

function longForm(fields: Record<string, string>): { mapping: string; every: boolean | null } {
  const mapping = [fields.published !== undefined ? `published ${fields.published}` : "", fields.target !== undefined ? `target ${fields.target}` : ""].filter(Boolean).join(", ");
  const address = fields.host_ip;
  if (address === undefined || ALL.has(address)) return { mapping, every: true };
  return { mapping, every: address.includes("$") ? null : false };
}

export function portsOnEveryInterface(text: string): PublishedPort[] {
  const found: PublishedPort[] = [];
  const add = (line: number, mapping: string, every: boolean | null) => {
    if (every !== false) found.push({ line, mapping, every: every === true });
  };
  const short = (line: number, raw: string) => {
    const entry = unquote(raw);
    if (/^[{[*&!]/.test(raw.trim()) && !/^\[[0-9a-f:]*\]:/i.test(entry)) return add(line, raw.trim(), null);
    add(line, entry, shortForm(entry));
  };
  const lines = text.split(/\r?\n/).map((line) => (line.trimStart().startsWith("#") ? "" : line.replace(/\s#.*$/, "")));
  for (let i = 0; i < lines.length; i++) {
    const key = /^(\s*)ports:\s*(.*)$/.exec(lines[i]!);
    if (!key) continue;
    const indent = key[1]!.length;
    const value = key[2]!.trim();
    if (value) {
      // on the line itself: a flow list of short entries, or what is not read
      const list = /^\[(.*)\]$/.exec(value);
      if (!list || /[{}]/.test(list[1]!.replace(/\$\{[^}]*\}/g, ""))) add(i + 1, list ? list[1]!.trim() : value, null);
      else for (const entry of list[1]!.split(",")) if (entry.trim()) short(i + 1, entry);
      continue;
    }
    // a block list: entries are the lines below, until one that is no deeper
    // than `ports:` and no entry
    let j = i + 1;
    while (j < lines.length) {
      const line = lines[j]!;
      if (!line.trim()) {
        j++;
        continue;
      }
      const entry = /^(\s*)-\s*(.*)$/.exec(line);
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

const step: Step = {
  id: "2.0/compose-port",
  from: "1.0.0",
  to: "2.0.0",
  title: "The compose file borgo writes publishes the app on this machine alone",
  docs: "upgrading.md#cli-and-tooling",
  detect(app) {
    const found: Finding[] = [];
    for (const file of app.files((f) => /(^|\/)(docker-)?compose[^/]*\.ya?ml$/i.test(f))) {
      for (const { line, mapping, every } of portsOnEveryInterface(app.read(file) ?? "")) {
        const loopback = /^\d+:\d+(\/\w+)?$/.test(mapping) ? `"127.0.0.1:${mapping}"` : "the same entry with 127.0.0.1 as its address (host_ip: 127.0.0.1 in the long form)";
        found.push({
          file,
          line,
          manual: true,
          confirm: true,
          message: every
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
