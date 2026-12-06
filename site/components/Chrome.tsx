import type { ReactNode } from "react";
import {
  AUTHOR,
  AUTHOR_GITHUB,
  AUTHOR_SITE,
  CASE_STUDY,
  GODOC,
  ISSUES,
  NPM,
  NPM_CREATE,
  PIAZZA,
  PIAZZA_REPO,
  RELEASES,
  REPO,
  SOURCE_OF_SITE,
  SPONSOR,
} from "@/lib/site";

export function Crest({ size = 32 }: { size?: number }) {
  return <img src="/logo.svg" alt="" width={size} height={size} className="crest" />;
}

const GitHubMark = () => (
  <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" fill="currentColor">
    <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.4c-2.23.48-2.7-1.07-2.7-1.07-.36-.93-.89-1.18-.89-1.18-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.71 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.03 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z" />
  </svg>
);

const External = () => (
  <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" className="ext">
    <path d="M4 2h6v6M10 2 3 9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function Nav({ version, here }: { version: string; here: string }) {
  const at = (path: string) => (here === path || (path !== "/" && here.startsWith(path)) ? "page" : undefined);
  return (
    <header className="nav">
      <a className="skip" href="#content">
        Skip to content
      </a>
      <div className="nav-in">
        <a className="brand" href="/" aria-label="borgo, home">
          <Crest size={34} />
          <span>borgo</span>
        </a>
        <a className="pill" href="/changelog" title="What changed in this version">
          v{version}
        </a>
        <button type="button" className="burger" data-menu-toggle aria-expanded="false" aria-controls="nav-links" aria-label="Menu">
          <span />
          <span />
          <span />
        </button>
        <nav className="nav-links" id="nav-links" aria-label="Site">
          <a href="/docs" aria-current={at("/docs")}>
            Docs
          </a>
          <a href="/showcase" aria-current={at("/showcase")}>
            Showcase
          </a>
          <a href="/benchmarks" aria-current={at("/benchmarks")}>
            Benchmarks
          </a>
          <a href="/changelog" aria-current={at("/changelog")}>
            Changelog
          </a>
          <a href="/#sponsor" className="nav-sponsor">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M8 14.2S1.6 10.4 1.6 5.9A3.3 3.3 0 0 1 8 4.6a3.3 3.3 0 0 1 6.4 1.3c0 4.5-6.4 8.3-6.4 8.3Z" fill="currentColor" />
            </svg>
            Sponsor
          </a>
          <a href={REPO} className="icon-link" aria-label="borgo on GitHub">
            <GitHubMark />
            <span className="only-menu">GitHub</span>
          </a>
          <button type="button" className="theme" data-theme-toggle aria-pressed="false" aria-label="Dark colours">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <circle className="t-sun" cx="12" cy="12" r="4.4" fill="currentColor" />
              <g className="t-rays" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5.3 5.3 7 7M17 17l1.7 1.7M18.7 5.3 17 7M7 17l-1.7 1.7" />
              </g>
              <path className="t-moon" d="M20 14.2A8.3 8.3 0 0 1 9.8 4 8.3 8.3 0 1 0 20 14.2Z" fill="currentColor" />
            </svg>
          </button>
        </nav>
      </div>
    </header>
  );
}

function Col({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="foot-col">
      <h2>{title}</h2>
      <ul>{children}</ul>
    </div>
  );
}

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <li>
    <a href={href} rel="noopener">
      {children}
      <External />
    </a>
  </li>
);

export function Footer({ version }: { version: string }) {
  return (
    <footer className="foot">
      <div className="foot-in">
        <div className="foot-brand">
          <a className="brand" href="/">
            <Crest size={44} />
            <span>borgo</span>
          </a>
          <p>
            <em>Italian for "village":</em> small, self-governing, self-hosted.
          </p>
          <p className="foot-by">
            Built by{" "}
            <a href={AUTHOR_SITE} rel="author noopener">
              {AUTHOR}
            </a>
            . Free and MIT-licensed.
          </p>
        </div>
        <Col title="Learn">
          <li>
            <a href="/docs/getting-started">Getting started</a>
          </li>
          <li>
            <a href="/docs">All the docs</a>
          </li>
          <li>
            <a href="/docs/why">Why borgo works this way</a>
          </li>
          <li>
            <a href="/docs/deploy">Deploying</a>
          </li>
          <li>
            <a href="/docs/api-reference">API reference</a>
          </li>
        </Col>
        <Col title="Project">
          <Out href={REPO}>Source on GitHub</Out>
          <Out href={RELEASES}>Releases</Out>
          <Out href={NPM}>borgo-framework on npm</Out>
          <Out href={NPM_CREATE}>create-borgo on npm</Out>
          <Out href={GODOC}>Go reference</Out>
          <Out href={ISSUES}>Issues</Out>
          <Out href={SPONSOR}>Sponsor borgo</Out>
        </Col>
        <Col title="Built with borgo">
          <Out href={PIAZZA}>piazza, workspace chat</Out>
          <Out href={PIAZZA_REPO}>piazza's source</Out>
          <Out href={SOURCE_OF_SITE}>This site's source</Out>
          <li>
            <a href="/showcase">The showcase</a>
          </li>
        </Col>
        <Col title="The author">
          <Out href={AUTHOR_SITE}>luigimicca.com</Out>
          <Out href={CASE_STUDY}>Why borgo exists</Out>
          <Out href={AUTHOR_GITHUB}>GitHub</Out>
        </Col>
      </div>
      <div className="foot-base">
        <span>
          This site is a borgo app, running borgo {version}: React pages rendered on Bun behind a Go binary, on one small server.
        </span>
        <span>
          <a href="/privacy">Privacy</a> · © {new Date().getUTCFullYear()} {AUTHOR}
        </span>
      </div>
    </footer>
  );
}
