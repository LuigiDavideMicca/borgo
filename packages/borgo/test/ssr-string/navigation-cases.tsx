// The pages of navigation-writer.test.ts beyond the renderer's corpus (corpus.tsx): lists and keys, client components
// with what a server page hands them, <OnlyIfDrawn>, elements the corpus writes among some that no answer has. Read as
// written and compiled. `values`: the table of client components, as boundaries.gen.ts has it.
// @ts-nocheck the cases write on purpose what the types refuse
import * as React from "react";
import { Fragment, Suspense, use, useContext, useId } from "react";
import { OnlyIfDrawn } from "../../src/only-if-drawn";
import { Kept } from "../../src/kept";
import { Segment } from "../../src/navigation-writer";
import { Box, Count, Counter, Drawing, Ided, Items, Measured, Panel, Reads, res, Slot, Tabs, Theme, Themed, Toggle, Turned, Twice, Waits, WaitsAndShows } from "./navigation-components";
export { resetCache, values } from "./navigation-components";

// ---- server components
const Late = ({ k, ms, children }: any) => <span>{use(res(k, ms))}{children}</span>;
const Async = async ({ k, ms }: any) => <q>{await res(k, ms)}</q>;
const Told = () => <strong>{useContext(Theme)}</strong>;
const Id = () => <span id={useId()}>id</span>;
const Row = ({ r }: any) => <li className={r.c}>{r.name}</li>;
const Boom = () => { throw new Error("SECRET of the error"); };
const Late3 = (at: number[]) => <>{at.map((ms, i) => <Suspense key={i} fallback={<i>w{i}</i>}><Late k={"o" + i} ms={ms}><Id /></Late></Suspense>)}</>;

// ---- pages as an app has them: components, which are compiled (an arrow handed to C is not)
const people = [{ id: 1, name: "a" }, { id: 2, name: "b", c: "x" }, { id: 30, name: 0 }];
const List = () => <ul className="people">{people.map((r) => <li key={r.id} className={r.c}><b>row</b> {r.name} of {people.length}</li>)}</ul>;
const Table = () => <table><tbody>{people.map((r) => <tr key={r.id}><td>no. {r.id}</td><td>{r.name} </td></tr>)}</tbody></table>;
const Cells = () => <main><h1>Still</h1><p title={people[0].name} hidden={false} style={{ color: "red", width: people.length }}>{people[1].name}{" "}{null}{true && <i>static</i>}</p><a href={"javascript:alert(" + people.length + ")"}>x</a></main>;
const Nested = () => <ul>{people.map((r) => <li key={r.id}>{r.name}<ol>{[1, 2].map((n) => <li key={n}>{n}<Id /></li>)}</ol></li>)}</ul>;
const Mixed = () => <div>{people.map((r) => (r.c ? <p key={r.id}>p {r.name}</p> : <b key={r.id}>b {r.name}</b>))}</div>;
const Empty = () => <div>{people.map((r) => (r.c ? null : <b key={r.id}>b {r.name}</b>))}{[].map(() => <i key="x" />)}</div>;
const Ids = () => <div><b>x</b><Id /> and <Id /> and <span>in <Id /> it <Id /></span></div>;
const Shelf = () => <div>{people.map((r) => <Box key={r.id} n={r.id} header={<h3>{r.name}</h3>}><p>held {r.name}</p><Row r={r} /></Box>)}</div>;
const Rows = () => <ul>{people.map((r) => <li key={r.id}>{r.name}<Panel open={r.id > 1}><em>more {r.name}</em></Panel></li>)}</ul>;
const Page = () => <Segment name="" address="/"><header>H {people.length}</header><Segment name="page" address="/x"><List /></Segment></Segment>;
const LateList = () => <section>{people.map((r) => <Suspense key={r.id} fallback={<i>wait {r.name}</i>}><Late k={"ll" + r.id} ms={10 - r.id % 7}>{r.name}</Late></Suspense>)}</section>;

const C = (name: string, el: () => any, more = {}) => ({ name, el, ...more });
export const cases = [
  C("page: a list", () => <List />),
  C("page: a table", () => <Table />),
  C("page: attributes", () => <Cells />),
  C("page: a list in a list", () => <Nested />),
  C("page: rows of two templates", () => <Mixed />),
  C("page: rows and nothing", () => <Empty />),
  C("page: ids", () => <Ids />),
  C("page: components in a list", () => <Shelf />),
  C("page: rows with components", () => <Rows />),
  C("page: segments", () => <Page />),
  C("page: a list that waits", () => <LateList />),
  C("rows", () => <ul>{[{ id: 1, name: "a" }, { id: 2, name: "b", c: "x" }, { id: 30, name: 0 }].map((r) => <li key={r.id} className={r.c}>{r.name}</li>)}</ul>),
  C("rows of a component", () => <ul>{["x", "y"].map((name) => <Row key={name} r={{ name }} />)}</ul>),
  C("rows of two kinds", () => <div>{[1, 2, 3].map((n) => (n % 2 ? <p key={n}>odd {n}</p> : <b key={n}>even {n}</b>))}</div>),
  C("rows with nothing in one", () => <div>{[1, 2, 3].map((n) => (n === 2 ? null : <p key={n}>row {n}</p>))}</div>),
  C("rows that wait", () => <div>{[8, 2].map((ms) => <Suspense key={ms} fallback="w"><Late k={"r" + ms} ms={ms} /></Suspense>)}</div>),
  C("keys twice, whole, cleaned", () => <div>{["1", "1", "01", "a\r\nb", "a\nb", ""].map((k) => <i key={k}>{k}</i>)}</div>),
  C("no keys", () => <div>{["a", 1, null, <b>x</b>, [2, <i>y</i>]]}</div>),
  C("a key outside a list", () => <main>{<p key="one">x</p>}{true && <Row key="two" r={{ name: 1 }} />}</main>),
  C("table rows", () => <table><tbody>{[1, 2].map((n) => <tr key={n}><td>{n}</td><td>{n * 1.5}</td></tr>)}</tbody></table>),
  C("texts", () => <p title={"a\r\nb\0c\ud800"}>{"x\r\ny\rz\0\ud800"}{0}{-0}{1.5}{NaN}{12n}{""}{false}{"<b>&amp;</b>"}</p>),
  C("svg and MathML", () => <div><svg viewBox="0 0 10 10" width={10}><title>svg title</title><g clipPath="url(#c)" strokeWidth={2} className="g"><path d="M0 0L1 1" /><use xlinkHref="#a" /><foreignObject><div className="fo"><p>in</p></div></foreignObject></g><a href="/s">l</a></svg><math><mi>x</mi></math></div>),
  C("empty elements", () => <div><br /><hr className="h" /><img src="/a.png" alt="a" width={1} /><video src="/v.mp4" controls muted playsInline /><details open><summary>s</summary>d</details><ol start={3} reversed><li value={5}>x</li></ol><map name="m"><area shape="rect" href="/a" alt="" /></map></div>),
  C("custom elements", () => React.createElement("my-el", { className: "c", foo: "bar", obj: { a: 1 }, num: 3, style: { color: "red" }, htmlFor: "x" }, "kid", React.createElement("x-y", null, "z"))),
  C("forms", () => <form action="/f"><input defaultValue={"a\"<b>"} name="q" /><input type="checkbox" defaultChecked /><textarea defaultValue={"\nline <b>"} /><textarea defaultValue="" /><select defaultValue="b"><option value="a">A {1}</option><option value="b">B</option><option>c</option></select><select multiple defaultValue={["x", "y"]}><option>x</option><option>y</option><option>z</option></select></form>),
  C("raw", () => <article><div dangerouslySetInnerHTML={{ __html: "<b>raw</b>&amp;<table><tr><td>1</table>" }} /><p dangerouslySetInnerHTML={{ __html: "\n<i>x</i>" }} /><pre>{"\nkeep"}</pre></article>),
  C("addresses", () => <p><a href="javascript:alert(1)">x</a><a href={" java\nscript:alert(1)"}>y</a><a href="/ok?a=1&b=2">z</a><a href="">e</a></p>),
  C("late in any order", () => <div>{Late3([9, 3, 6])}</div>),
  C("late in the other order", () => <div>{Late3([3, 6, 9])}</div>),
  C("late within late", () => <Suspense fallback="one"><Late k="1" ms={2}><Suspense fallback="two"><Late k="2" ms={8} /></Suspense></Late></Suspense>),
  C("a fallback with a Suspense", () => <Suspense fallback={<div><Suspense fallback="inner"><b>there</b></Suspense></div>}><Late k="f" ms={3} /></Suspense>),
  C("a fallback that waits", () => <Suspense fallback={<div><Suspense fallback="inner"><Late k="g" ms={2} /></Suspense></div>}><Late k="f" ms={6} /></Suspense>),
  C("late failed", () => <div><Suspense fallback={<i>sorry</i>}><Late k="e" ms={2}><Boom /></Late></Suspense>after</div>),
  C("segments", () => <Segment name="" address="/"><div><Segment name="page" address="/a?b">x</Segment></div></Segment>),
  C("client: props", () => <Box n={3} title="t" a={[1, null, { b: "c" }]} d={undefined} n2={-2.5} date={new Date(5).toISOString()} s={"\r\nx\0"} />),
  C("client: a text", () => <Box>{"hello "}{5}{false}{null}</Box>),
  C("client: elements", () => <Box header={<h2 className="h">head <i>i</i></h2>}><p>one</p><Row r={{ name: "two" }} /></Box>),
  C("client: in a client", () => <Box><Box n={2}><Box n={3}>deep</Box></Box></Box>),
  C("client: in an element", () => <Box><div><p>x<Box n={2}>y</Box></p></div></Box>),
  C("client: under a server component", () => { const S = () => <div><Box n={7}><Told /></Box></div>; return <Box><S /></Box>; }),
  C("client: closed", () => <Panel open={false}><Row r={{ name: "hidden" }} /></Panel>),
  C("client: open", () => <Panel open><Row r={{ name: "shown" }} /></Panel>),
  C("client: guarded, closed", () => <Panel open={false}><OnlyIfDrawn><Row r={{ name: "hidden" }} /></OnlyIfDrawn></Panel>),
  C("client: guarded, open", () => <Panel open><OnlyIfDrawn><Row r={{ name: "shown" }} /></OnlyIfDrawn></Panel>),
  C("client: guarded in a guarded", () => <Panel open><OnlyIfDrawn><div><Panel open={false} otherwise={<Row r={{ name: "else" }} />}><OnlyIfDrawn><p>hidden</p></OnlyIfDrawn></Panel></div></OnlyIfDrawn></Panel>),
  C("client: guarded and late", () => <Suspense fallback="w"><Late k="gl" ms={3}><Panel open><OnlyIfDrawn><Late k="gm" ms={3} /></OnlyIfDrawn></Panel></Late></Suspense>),
  C("client: context", () => <Themed value="dark"><Told /><Reads /></Themed>),
  C("client: context, late", () => <Themed value="dark"><Suspense fallback="w"><Late k="cl" ms={3}><Told /></Late></Suspense></Themed>),
  C("client: context of a server's", () => <Theme value="outer"><Box><Told /></Box></Theme>),
  C("client: clones", () => <Items><li key="a">one</li><li>two <b>b</b></li>{[3, 4].map((n) => <li key={n}>n{n}</li>)}text{6}</Items>),
  C("client: clones a server's", () => <Items>{[1, 2].map((n) => <Row key={n} r={{ name: n }} />)}</Items>),
  C("client: asChild", () => <Slot className="btn"><a href="/x">go <i>x</i></a></Slot>),
  C("client: a fragment", () => <Items><><li>a</li></><Fragment key="k"><li>b</li></Fragment></Items>, { clone: true }),
  C("client: members", () => <Tabs><Tabs.List id="l">x</Tabs.List></Tabs>),
  C("client: ids", () => <div><Id /><Ided><Id /></Ided><Ided><Id /><Id /></Ided></div>),
  C("client: keys", () => <div>{[1, 2].map((n) => <Box key={n} n={n} />)}<Box key="alone" /></div>),
  C("client: in a list with server children", () => <ul>{[1, 2].map((n) => <li key={n}><Box n={n}><Row r={{ name: n }} /></Box></li>)}</ul>),
  C("client: table rows", () => { return <table><tbody><tr><td><Box><b>x</b></Box></td></tr></tbody></table>; }),
  C("client: waits", () => <Suspense fallback="w"><Waits k="cw" ms={3} /></Suspense>, { own: true }),
  C("client: a server child that waits", () => <Suspense fallback="w"><Box><Late k="sw" ms={3} /></Box></Suspense>),
  C("client: a Suspense among its children", () => <Box><Suspense fallback={<i>w</i>}><Late k="sx" ms={3} /></Suspense><p>x</p></Box>),
  C("client: an async component", () => <Box><Async k="as" ms={2} /></Box>),
  C("client: shown twice", () => <Twice><Row r={{ name: "2x" }} /></Twice>),
  C("client: counts", () => <Count><p>1</p>{null}{[1, 2].map((n) => <b key={n} />)}x</Count>),
  C("client: raw", () => <Box><p dangerouslySetInnerHTML={{ __html: "<b>x</b>" }} /><Row r={{ name: "y" }} /></Box>),
  C("client: guarded, shown after a wait", () => <Suspense fallback="w"><WaitsAndShows k="ws" ms={3}><OnlyIfDrawn><Row r={{ name: "after" }} /></OnlyIfDrawn></WaitsAndShows></Suspense>),
  C("client: context, given after a wait", () => <div><Suspense fallback="w"><WaitsAndShows k="wt" ms={3}><Themed value="late"><Told /></Themed></WaitsAndShows></Suspense></div>),
  C("client: guarded, shown twice", () => <Twice><OnlyIfDrawn><Row r={{ name: "2g" }} /></OnlyIfDrawn></Twice>),
  C("client: kept", () => <Kept><Box n={4}><Told /></Box></Kept>),
  // ---- what a click changes: compared after each click, in a browser (e2e/navigation-client.e2e.ts)
  C("click: counters", () => <main><Counter label="a" start={3} /><p>between</p><Counter label="b" /></main>),
  C("click: server children shown, hidden and shown", () => <Toggle><p className="x">held <i>in</i></p><Counter label="inside" /></Toggle>),
  C("click: open from the start", () => <Toggle open><ul>{people.map((r) => <li key={r.id}>{r.name}<Counter label={"of " + r.id} /></li>)}</ul></Toggle>),
  C("click: a kept child", () => <Toggle><Kept><p>kept</p><Counter label="kept" /> text</Kept></Toggle>),
  C("click: a component in one in one", () => <Toggle name="a" open><Toggle name="b"><Toggle name="c"><Counter label="deep" /></Toggle></Toggle></Toggle>),
  C("click: a list turned round", () => <Turned>{people.map((r) => <div key={r.id}>{r.name}<Counter label={"n" + r.id} /></div>)}</Turned>),
  C("click: kept children turned round", () => <Turned>{people.map((r) => <Kept key={r.id}><b>{r.name}</b><Counter label={"k" + r.id} /></Kept>)}</Turned>),
  C("click: shown twice", () => <Twice><Kept><Counter label="twice" /> and <i>x</i></Kept></Twice>),
  C("click: a part that waited in a shown child", () => <Toggle open><Suspense fallback={<i>wait</i>}><Late k="cl1" ms={5}><Counter label="late" /></Late></Suspense></Toggle>),
  C("click: a part that waited in a child not shown yet", () => <Toggle><Kept><Suspense fallback={<i>wait</i>}><Late k="cl2" ms={5}><Counter label="late" /></Late></Suspense> after</Kept></Toggle>),
  C("click: a part at the top of kept children", () => <Toggle open><Kept>before <Suspense fallback="wait"><Late k="cl3" ms={5} /></Suspense> after</Kept></Toggle>),
  C("click: shown in a drawing", () => <Drawing><Kept><circle r="3" /><a href="/x"><text>t</text></a></Kept></Drawing>),
  C("click: a component shown in a drawing", () => <Drawing><Kept><circle r="3" /><Themed value="dark"><Reads /></Themed></Kept></Drawing>),
  C("click: a context through server children", () => <Themed value="dark"><section><Reads /><Toggle><Reads /></Toggle></section></Themed>),
  C("measured in a layout effect", () => <Measured><p>one</p><p>two <b>three</b></p><Counter label="c" /></Measured>),
  C("measured, kept", () => <Measured><Kept><p>one</p><Measured><i>in</i></Measured></Kept></Measured>),
  C("fields", () => <form action="/x"><input name="appendChild" defaultValue="a" /><input type="checkbox" name="insertBefore" defaultChecked /><input name="parentNode" /><select name="childNodes" defaultValue="2"><option value="1">one</option><option value="2">two</option></select><textarea name="nextSibling" defaultValue={"x\ny"} /><Counter label="in a form" /></form>),
  C("two parts in one line of siblings, late first", () => <div>a<Suspense fallback={<i>w1</i>}><Late k="s1" ms={12} /></Suspense>b<Suspense fallback={null}><Late k="s2" ms={3} /></Suspense><Suspense fallback="w3"><Late k="s3" ms={7} /></Suspense>c</div>),
];
