// The pages' trees, written once: pages/s-<name>.tsx renders one as a server page (hydrate = false, the client
// components of components/kit.tsx its boundaries), pages/r-<name>.tsx as a page that hydrates whole - one React
// tree, which is what the first is compared with.
import { useId } from "react";
import { Bomb, Census, CloneDeep, Counter, Deep, Deepest, Through, Twice, Wrap } from "../components/kit";

// (a server component that calls a hook: what it draws is kept - markup the browser places and does not read)
function Stamp() {
  const id = useId();
  return (
    <p className="stamp" data-hooked={id.length > 0}>
      kept <b>markup</b>
    </p>
  );
}
const ROWS = ["751764", "166333", "465938", "201571", "888640"];

// (data 120 objects deep, and client components handed one another as children: the records of the page nest
// past what a browser reads in a script, and are written as a text for JSON.parse - util.ts, recordsLiteral)
const deepData = (n: number): unknown => {
  let v: unknown = { end: "the innermost value" };
  for (let i = 0; i < n; i++) v = { in: v };
  return v;
};
const nested = (n: number, inner: React.ReactNode): React.ReactNode => {
  let v = inner;
  for (let i = 0; i < n; i++) v = <Through>{v}</Through>;
  return v;
};

export const trees = {
  // a page that is kept (page cache, export) and holds both things a kept copy must carry whole: markup a parser
  // moves, which leaves with the script that puts it back, and records too deep for a script's literal
  heavy: () => (
    <main>
      <Wrap>
        <p className="outer">
          in a p{" "}
          <div className="inner">
            a div in it <Counter name="N" />
          </div>{" "}
          tail
        </p>
        <Stamp />
      </Wrap>
      <section className="deep">{nested(110, <Deepest data={deepData(120)} />)}</section>
      <Counter name="L" />
    </main>
  ),
  // markup a parser does not leave as it was written - a <div> in a <p>, a row without its <tbody> - with a
  // client component inside it, raw HTML with end tags too many, a kept child and a client component after them
  nested: () => (
    <main>
      <Wrap>
        <p className="outer">
          in a p{" "}
          <div className="inner">
            a div in it <Counter name="N" />
          </div>{" "}
          tail
        </p>
        <table className="t">
          <tr>
            <td>a row without its tbody</td>
          </tr>
        </table>
        <div className="raw" dangerouslySetInnerHTML={{ __html: "<b>bold</b></div></section><i>after the end tags</i>" }} />
        <Stamp />
      </Wrap>
      <Counter name="L" />
    </main>
  ),
  // what a kept copy of a page must hold to be the page again: an element around the children (its slot ends
  // with it), rows whose comments carry no number and whose record says each as the row before it, a kept
  // child, a client component among them
  cached: () => (
    <main>
      <Wrap>
        <section className="around">
          <Stamp />
          <Counter name="C" />
        </section>
        {ROWS.map((k, i) => (
          <p key={k} className="row">
            <b>{i}</b> row <a href={"/r/" + k}>open {k}</a>
          </p>
        ))}
      </Wrap>
    </main>
  ),
  count: () => (
    <main>
      <Wrap>
        <b key="x">x</b>
        <p>
          para <i>i</i>
        </p>
        text
        {7}
        {null}
        <Counter name="A" />
      </Wrap>
    </main>
  ),
  clone: () => (
    <main>
      <CloneDeep>
        <ul className="list">
          <li>
            <b>a</b> item
          </li>
          text
          <li className="second">b</li>
        </ul>
      </CloneDeep>
    </main>
  ),
  twice: () => (
    <main>
      <Twice>
        <p>
          <b>copy </b>
          <Counter name="T" />
        </p>
      </Twice>
    </main>
  ),
  values: () => (
    <main>
      <Census>
        {undefined}
        {null}
        {false}
        {true}
        {""}
        {0}
        text
        {[<b key="x">x</b>, [undefined, <i key="y">y</i>]]}
        <p>in</p>
      </Census>
    </main>
  ),
  deep: () => (
    <main>
      <Deep>
        <section>
          <ul key="list">
            <li>
              <b>1</b> one
            </li>
            <li key="two">2</li>
          </ul>
          between
          <p>tail</p>
        </section>
      </Deep>
    </main>
  ),
  error: () => (
    <main>
      <p className="kept">server text</p>
      <Bomb />
    </main>
  ),
};
