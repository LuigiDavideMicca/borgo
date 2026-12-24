// The part of the browser half of "use client" boundaries (boundary-runtime.js) that only a document with a boundary
// among server children needs: one file, shared by every page's entry, asked for by the runtime when it finds such
// a boundary and before it mounts anything. It imports nothing: the runtime hands it the React it has.
//
// A boundary inside a slot is a root of its own, and the root around it mounts it: where its component draws the
// slot it leaves a component that draws nothing (Nest), which reads every context provided above that place and
// hands the inner root the same providers with the same values, now and whenever one changes. So a provider in a
// client component reaches the client components among its server children, as it would in one tree.
// Where the inner boundary stands directly among the slot's nodes, its own nodes must belong to its root alone -
// two roots on one node write over each other's marks on it, and the outer one erases them when it lets the node
// go - so they are put between a "$" and a "/$" comment, which the outer root reads as a Suspense boundary that
// never finishes hydrating (React keeps the nodes of such a boundary as they are and makes nothing for them) and
// the inner root takes as the two ends of its container.
//
// What it reads of React beyond its documented surface: to find the providers above a slot, the fiber of a class
// component (_reactInternals), its parents (return) and which of them provide a context (tag 10, whose type is
// the context): react-dom 19.3.1, held by test/boundaries-dom.test.ts.
export function nest(h, Component, use, useLayoutEffect, kept, mount, element, slots) {
  // Where a slot is drawn, for each boundary in it: the contexts provided above this place, the nearest first
  class Nest extends Component {
    render() {
      const cs = [];
      for (let f = this._reactInternals; f; f = f.return) if (f.tag === 10 && !cs.includes(f.type)) cs.push(f.type);
      return h(Inner, { ...this.props, cs });
    }
  }
  // ...and the root of that boundary, given them: hydrated once the root around it has its nodes, and rendered
  // again, in the same commit, when a value changes. Where the boundary stands directly among this root's nodes
  // (d), this is also what keeps them: reading every context above is what stops React, when one of them changes,
  // from looking below for readers - it would find the boundary that never hydrates, and render it from nothing
  function Inner({ s, cs, d }) {
    const vs = cs.map(use);
    useLayoutEffect(() => {
      // one boundary that cannot be mounted costs that boundary
      try {
        const el = (s.$l ||= element(s)) && cs.reduce((el, c, i) => h(c, { value: vs[i] }, el), s.$l);
        if (s.$r) s.$r.render(el);
        // (between the two comments written below, where it has them)
        else if (el) s.$r = s.$d ? mount(s, el, s.nextSibling, s.$e.previousSibling) : mount(s, el);
      } catch (x) { console.error(x); }
      // (not at every render: a root that is told to render before it has hydrated starts over from nothing)
    }, vs);
    return d && kept;
  }
  // what stands between the two comments of a slot now
  const left = (m) => {
    const n = [];
    for (let x = m.n[0]; x; x = x === m.n[m.n.length - 1] ? 0 : x.nextSibling) n.push(x);
    m.n = n;
  };
  // the boundaries that stand directly among a slot's nodes: marked for the root around them, before it reads them
  for (const k in slots) {
    const m = slots[k];
    let marked;
    for (const s of m.b) {
      if (m.n && !s.$d && m.n[0].parentNode === s.parentNode) {
        s.$d = marked = 1;
        s.after(document.createComment("$"));
        s.$e.before(document.createComment("/$"));
      }
    }
    if (marked) left(m);
  }
  return { N: Nest, left };
}
