// Since 2.0 the compose file borgo writes publishes the app on this machine
// alone ("127.0.0.1:3000:3000"); 1.x wrote "3000:3000", every interface. A
// file already in an app is the app's: nothing rewrites it, and an upgrade
// changes nothing of who reaches the port. But it is the one place where a
// 1.x default left an app reachable around its proxy, so each such line is
// named, and the question stays pending until --confirm.
import type { Finding, Step } from "../../upgrade";

// a published port with no address before it: "3000:3000", 8080:3000,
// "3000:3000/tcp" - not "127.0.0.1:3000:3000", not a bare container port
const everyInterface = /^["']?(\d+):(\d+)(?:\/\w+)?["']?$/;

export function portsOnEveryInterface(text: string): { line: number; mapping: string }[] {
  const found: { line: number; mapping: string }[] = [];
  const lines = text.split(/\r?\n/);
  let block = -1; // the indentation of a `ports:` whose entries are below it
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.replace(/\s+#.*$/, "");
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indent = raw.length - raw.trimStart().length;
    const key = /^\s*ports:\s*(.*)$/.exec(raw);
    if (key) {
      block = indent;
      const inline = /^\[(.*)\]$/.exec(key[1]!.trim());
      for (const entry of inline ? inline[1]!.split(",") : []) {
        const mapping = entry.trim();
        if (everyInterface.test(mapping)) found.push({ line: i + 1, mapping: mapping.replace(/["']/g, "") });
      }
      continue;
    }
    if (block < 0) continue;
    const entry = /^\s*-\s*(.+)$/.exec(raw);
    if (!entry || indent < block) {
      block = -1;
      continue;
    }
    const mapping = entry[1]!.trim();
    if (everyInterface.test(mapping)) found.push({ line: i + 1, mapping: mapping.replace(/["']/g, "") });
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
      for (const { line, mapping } of portsOnEveryInterface(app.read(file) ?? "")) {
        found.push({
          file,
          line,
          manual: true,
          confirm: true,
          message:
            `${file} publishes "${mapping}" on every interface of the host, as borgo 1.x wrote it; a port docker publishes that way is reachable past the host's firewall, around the proxy in front. ` +
            `The upgrade does not edit this file and nothing changes until you do. With a proxy on the same machine: "127.0.0.1:${mapping}", which is what borgo writes since 2.0. With no proxy, or one on another machine, the line is right as it is. Then: borgo upgrade --confirm 2.0/compose-port`,
        });
      }
    }
    return found;
  },
};

export default step;
