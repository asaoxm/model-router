import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";

const FOOTER_LINKS = [
  { href: "/dashboard/playground", label: "Playground" },
  { href: "/dashboard/activity", label: "Activity" },
  { href: "/dashboard/models", label: "Models" },
  { href: "/dashboard/routing", label: "Routing" },
  { href: "/control", label: "Sign in" },
];

export function HomeFooter() {
  return (
    <footer className="marketing-footer" aria-label="Footer">
      <div className="marketing-footer__inner">
        <div className="marketing-footer__brand">
          <BrandMark className="marketing-footer__mark" />
          <span className="marketing-footer__name">Adaptive ModelPilot</span>
        </div>
        <nav className="marketing-footer__links" aria-label="Footer">
          {FOOTER_LINKS.map((l) => (
            <Link key={l.href} href={l.href} className="marketing-footer__link">
              {l.label}
            </Link>
          ))}
        </nav>
        <p className="marketing-footer__copy">Deterministic routing gateway.</p>
      </div>
    </footer>
  );
}
