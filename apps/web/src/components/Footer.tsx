import { CONSOLE_URL, LOGIN_URL } from "../lib/links";

export function Footer() {
  return (
    <footer className="footer">
      <div className="page footer__inner">
        <div className="footer__brand">
          <img className="brand__mark" src="/favicon.svg" alt="" aria-hidden="true" draggable={false} />
          <div>
            <p className="type-title-medium">ModelRouter</p>
            <p className="type-label-medium muted">Phase 1 in progress · static routing first</p>
          </div>
        </div>

        <nav className="footer__nav" aria-label="Footer">
          <a href="#product">Product</a>
          <a href="#how-it-works">How it works</a>
          <a href="#demo">Demo</a>
          <a href="#faq">FAQ</a>
          <a href={CONSOLE_URL}>Console</a>
          <a href={LOGIN_URL}>Sign in</a>
        </nav>

        <p className="type-label-medium muted footer__note">
          Catalog data: models.dev (MIT). Compatibility is built from public documentation only.
        </p>
      </div>
    </footer>
  );
}
