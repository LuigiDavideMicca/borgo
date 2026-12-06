import { useState, type ReactNode } from "react";

// The claim of the framework, played out: a field is renamed in Go, the
// generated types follow, and the page that read the old name stops
// compiling. Three steps, and the reader takes them.

const K = ({ children }: { children: ReactNode }) => <span className="hljs-keyword">{children}</span>;
const S = ({ children }: { children: ReactNode }) => <span className="hljs-string">{children}</span>;
const C = ({ children }: { children: ReactNode }) => <span className="hljs-comment">{children}</span>;
const Ty = ({ children }: { children: ReactNode }) => <span className="hljs-type">{children}</span>;
const F = ({ children }: { children: ReactNode }) => <span className="hljs-title">{children}</span>;

type Step = 0 | 1 | 2;

const STEPS: Array<{ label: string; say: string }> = [
  { label: "As written", say: "A Go handler answers with a Note. borgogen reads it and writes the TypeScript type; the page's loader is typed without declaring anything." },
  { label: "Rename a field in Go", say: "Title becomes Headline in Go. The generated type follows on the next save, and tsc fails on the page that still reads note.title." },
  { label: "Fix the page", say: "The page reads note.headline. Nothing was kept in step by hand: there is no spec between the two, because the Go code is the spec." },
];

export default function Bridge() {
  const [step, setStep] = useState<Step>(0);
  const [hot, setHot] = useState<string | null>(null);
  const renamed = step >= 1;
  const fixed = step === 2;
  const field = renamed ? "Headline" : "Title";
  const key = renamed ? "headline" : "title";
  const read = fixed ? "headline" : "title";
  const broken = step === 1;
  const gap = (name: string) => " ".repeat(field.length - name.length + 1);

  const mark = (name: string) => ({
    "data-hot": hot === name ? "" : undefined,
    onMouseEnter: () => setHot(name),
    onMouseLeave: () => setHot(null),
  });

  return (
    <div className="bridge" data-step={step}>
      <div className="bridge-steps" role="group" aria-label="The three steps">
        {STEPS.map((s, i) => (
          <button key={s.label} type="button" aria-pressed={step === i} onClick={() => setStep(i as Step)}>
            <i>{i + 1}</i>
            {s.label}
          </button>
        ))}
      </div>
      <p className="bridge-say" aria-live="polite">
        {STEPS[step].say}
      </p>

      <div className="bridge-panes">
        <figure className="pane">
          <figcaption>
            <span className="dot go" />
            api/notes.go
          </figcaption>
          <pre>
            <code>
              <K>type</K> <Ty>Note</Ty> <K>struct</K> {"{"}
              {"\n  "}
              <span className="pair" {...mark("id")}>ID</span>{gap("ID")}<Ty>int</Ty>{"    "}<S>{'`json:"id"`'}</S>
              {"\n  "}
              <span className="pair changed" {...mark("title")} data-changed={renamed ? "" : undefined}>{field}</span>{gap(field)}<Ty>string</Ty>{" "}<S>{`\`json:"${key}"\``}</S>
              {"\n  "}
              <span className="pair" {...mark("done")}>Done</span>{gap("Done")}<Ty>bool</Ty>{"   "}<S>{'`json:"done"`'}</S>
              {"\n}"}
              {"\n\n"}
              <C>{"//borgo:route GET /api/notes/{id}"}</C>
              {"\n"}
              <K>func</K> <F>GetNote</F>(w http.ResponseWriter, r *http.Request) {"{"}
              {"\n  "}note := find(r.PathValue(<S>"id"</S>))
              {"\n  "}borgo.JSON(w, http.StatusOK, note)
              {"\n}"}
            </code>
          </pre>
        </figure>

        <div className="bridge-wire" aria-hidden="true">
          <span>borgogen</span>
          <svg viewBox="0 0 120 24" width="120" height="24">
            <path d="M2 12 H112" className="wire" />
            <path d="M104 5 l10 7 l-10 7" className="wire" />
            <circle r="3.5" cy="12" className="spark" />
          </svg>
          <span className="wire-note">reads the Go source,<br />writes the types</span>
        </div>

        <figure className="pane" data-broken={broken ? "" : undefined}>
          <figcaption>
            <span className="dot ts" />
            pages/notes/[id].tsx
            <span className="verdict">{broken ? "tsc: 1 error" : "tsc: clean"}</span>
          </figcaption>
          <pre>
            <code>
              <K>export async function</K> <F>loader</F>(ctx: <Ty>LoaderContext</Ty>) {"{"}
              {"\n  "}
              <K>const</K> note = <K>await</K> ctx.api(<S>"GET /api/notes/{"{id}"}"</S>, {"{"}
              {"\n    "}params: ctx.params,
              {"\n  "}{"}"});
              {"\n  "}
              <C>{"// note: { "}</C>
              <C><span className="pair" {...mark("id")}>id</span>: number; <span className="pair changed" {...mark("title")} data-changed={renamed ? "" : undefined}>{key}</span>: string; <span className="pair" {...mark("done")}>done</span>: boolean {"}"}</C>
              {"\n  "}
              <K>return</K> {"{ "}heading: note.<span className={broken ? "squiggle" : "pair"} {...mark("title")}>{read}</span>, done: note.<span className="pair" {...mark("done")}>done</span>{" }"};
              {"\n"}{"}"}
            </code>
          </pre>
          {broken && (
            <p className="tsc" role="status">
              <b>error TS2339:</b> Property 'title' does not exist on type 'Note'.
            </p>
          )}
        </figure>
      </div>
    </div>
  );
}
