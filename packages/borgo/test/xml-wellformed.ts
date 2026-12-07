// A strict reader of the XML borgo writes, for the tests: every rule of XML
// 1.0 well-formedness those files can break is a throw here, and the tree it
// returns holds the text decoded, so a test compares what a reader would see.
export type XmlNode = { name: string; attrs: Record<string, string>; children: XmlNode[]; text: string };

const NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*/;
const PREDEFINED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function validChar(cp: number): boolean {
  return cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
}

function decode(raw: string, where: string): string {
  if (raw.includes("<")) throw new Error(`a raw < in ${where}`);
  return raw.replace(/&([^;]*);?/g, (whole, ref: string) => {
    if (!whole.endsWith(";")) throw new Error(`an & that starts no reference in ${where}: ${JSON.stringify(raw.slice(0, 80))}`);
    if (ref in PREDEFINED) return PREDEFINED[ref]!;
    const m = /^#(?:x([0-9A-Fa-f]+)|([0-9]+))$/.exec(ref);
    if (!m) throw new Error(`an undefined entity &${ref}; in ${where}`);
    const cp = m[1] ? parseInt(m[1], 16) : parseInt(m[2]!, 10);
    if (!validChar(cp)) throw new Error(`a reference to a character XML has no place for, &${ref};`);
    return String.fromCodePoint(cp);
  });
}

export function parseXml(xml: string): XmlNode {
  for (const ch of xml) {
    if (!validChar(ch.codePointAt(0)!)) throw new Error(`a character XML 1.0 cannot carry: U+${ch.codePointAt(0)!.toString(16)}`);
  }
  let i = 0;
  const decl = /^<\?xml version="1\.0" encoding="UTF-8"\?>\n?/.exec(xml);
  if (decl) i = decl[0].length;
  else if (xml.startsWith("<?xml")) throw new Error("a malformed xml declaration");
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    const text = xml.slice(i, lt < 0 ? xml.length : lt);
    if (text) {
      if (text.includes("]]>")) throw new Error("]]> in text");
      if (stack.length === 0) {
        if (text.trim()) throw new Error(`text outside the root: ${JSON.stringify(text.slice(0, 40))}`);
      } else stack[stack.length - 1]!.text += decode(text, "text");
    }
    if (lt < 0) break;
    i = lt;
    if (xml.startsWith("<![CDATA[", i)) {
      if (stack.length === 0) throw new Error("CDATA outside the root");
      const end = xml.indexOf("]]>", i);
      if (end < 0) throw new Error("an unclosed CDATA section");
      stack[stack.length - 1]!.text += xml.slice(i + 9, end);
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<!--", i)) {
      const end = xml.indexOf("-->", i);
      if (end < 0) throw new Error("an unclosed comment");
      i = end + 3;
      continue;
    }
    if (xml.startsWith("</", i)) {
      const name = NAME.exec(xml.slice(i + 2))?.[0];
      const top = stack.pop();
      if (!name || !top || top.name !== name) throw new Error(`</${name}> closes ${top ? `<${top.name}>` : "nothing"}`);
      i += 2 + name.length;
      while (/\s/.test(xml[i] ?? "")) i++;
      if (xml[i] !== ">") throw new Error(`a malformed end tag </${name}`);
      i++;
      continue;
    }
    const name = NAME.exec(xml.slice(i + 1))?.[0];
    if (!name) throw new Error(`a < that starts no tag at ${i}: ${JSON.stringify(xml.slice(i, i + 40))}`);
    if (stack.length === 0 && root) throw new Error(`a second root <${name}>`);
    const node: XmlNode = { name, attrs: {}, children: [], text: "" };
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else root = node;
    i += 1 + name.length;
    for (;;) {
      const space = /^\s*/.exec(xml.slice(i))![0].length;
      i += space;
      if (xml.startsWith("/>", i)) {
        i += 2;
        break;
      }
      if (xml[i] === ">") {
        i++;
        stack.push(node);
        break;
      }
      if (!space) throw new Error(`no space before an attribute of <${name}>`);
      const attr = NAME.exec(xml.slice(i))?.[0];
      if (!attr) throw new Error(`a malformed attribute in <${name}>: ${JSON.stringify(xml.slice(i, i + 40))}`);
      i += attr.length;
      if (xml[i] !== "=") throw new Error(`attribute ${attr} of <${name}> has no value`);
      const quote = xml[i + 1];
      if (quote !== '"' && quote !== "'") throw new Error(`attribute ${attr} of <${name}> is not quoted`);
      const end = xml.indexOf(quote, i + 2);
      if (end < 0) throw new Error(`attribute ${attr} of <${name}> never closes`);
      if (attr in node.attrs) throw new Error(`attribute ${attr} twice in <${name}>`);
      node.attrs[attr] = decode(xml.slice(i + 2, end), `attribute ${attr}`);
      i = end + 1;
    }
  }
  if (stack.length) throw new Error(`<${stack[stack.length - 1]!.name}> is never closed`);
  if (!root) throw new Error("no root element");
  return root;
}

export const child = (node: XmlNode, name: string) => node.children.find((c) => c.name === name);
export const children = (node: XmlNode, name: string) => node.children.filter((c) => c.name === name);
