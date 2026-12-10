import type { HeadContext } from "borgo-framework";
import { href } from "borgo-framework";
import { releases } from "@/lib/releases";
import { RELEASES, doc, seo } from "@/lib/site";

const WORDS = "What changed in each release of borgo, newest first, with an upgrade guide for every change you would notice.";

export const head = (_: unknown, ctx: HeadContext) => seo(ctx, href("/changelog"), "Changelog", WORDS);
export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

export async function loader() {
  return { releases: releases() };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

export default function Changelog({ releases }: Props) {
  return (
    <main className="changelog">
      <header className="page-head">
        <p className="eyebrow">Changelog</p>
        <h1>
          What changed, <em>release by release</em>.
        </h1>
        <p className="lede">
          borgo follows semantic versioning, with a written policy for what stable means. Anything a release changes that you can notice without asking for it is
          in the upgrade guide, with a checklist.
        </p>
        <div className="page-tools">
          <a className="btn primary" href={doc("upgrading")}>
            The upgrade guide
          </a>
          <a className="btn" href={doc("api-stability")}>
            The stability policy
          </a>
          <a className="btn ghost" href={RELEASES} rel="noopener">
            Release notes on GitHub
          </a>
        </div>
      </header>
      <ol className="releases">
        {releases.map((r, i) => (
          <li key={r.version} id={`v${r.version}`}>
            <div className="release-head">
              <h2>
                <a href={`#v${r.version}`}>{r.version}</a>
              </h2>
              {i === 0 && <span className="pill">latest</span>}
              {r.date && <time dateTime={r.date}>{r.date}</time>}
              <a href={r.url} rel="noopener" className="release-diff" aria-label={`The diff for ${r.version}`}>
                the diff
              </a>
            </div>
            <div className="prose small" dangerouslySetInnerHTML={{ __html: r.html }} />
          </li>
        ))}
      </ol>
    </main>
  );
}
