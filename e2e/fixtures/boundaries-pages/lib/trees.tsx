// The pages' trees, written once: pages/s-<name>.tsx renders one as a server page (hydrate = false, the client
// components of components/kit.tsx its boundaries), pages/r-<name>.tsx as a page that hydrates whole - one React
// tree, which is what the first is compared with.
import { Bomb, Census, CloneDeep, Counter, Deep, Twice, Wrap } from "../components/kit";

export const trees = {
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
