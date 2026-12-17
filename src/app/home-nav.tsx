"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";

const NAV_LINKS = [
  { href: "/dashboard/playground", label: "Playground" },
  { href: "/dashboard/activity", label: "Activity" },
  { href: "/dashboard/models", label: "Models" },
  { href: "/dashboard/routing", label: "Routing" },
];

export function HomeNav() {
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  const onScroll = useCallback(() => {
    setScrolled(window.scrollY > 10);
  }, []);

  useEffect(() => {
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [onScroll]);

  useEffect(() => {
    if (!menuOpen) return;
    // The button that opened the menu gets focus back when it closes.
    const menuButton = menuButtonRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    const onResize = () => {
      if (window.innerWidth > 860) setMenuOpen(false);
    };

    // Lock the page behind the panel so a phone scroll does not move content
    // under the scrim. Compensate for a desktop scrollbar disappearing.
    const previousOverflow = document.body.style.overflow;
    const previousPadding = document.body.style.paddingRight;
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (scrollbar > 0) document.body.style.paddingRight = `${scrollbar}px`;

    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    panelRef.current?.querySelector<HTMLElement>("a, button")?.focus();

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPadding;
      menuButton?.focus();
    };
  }, [menuOpen]);

  const closeMenu = useCallback(() => setMenuOpen(false), []);

  return (
    <header
      className={`marketing-nav ${scrolled ? "marketing-nav--scrolled" : ""}`}
      data-nav
      aria-label="Marketing navigation"
    >
      <span className="marketing-nav__progress" aria-hidden="true" />
      <div className="marketing-nav__inner">
        <Link href="/" className="marketing-nav__brand">
          <BrandMark className="marketing-nav__mark" />
          <span className="marketing-nav__name">Adaptive ModelPilot</span>
        </Link>

        <nav className="marketing-nav__links" aria-label="Product">
          {NAV_LINKS.map((link) => (
            <Link key={link.href} href={link.href} className="marketing-nav__link">
              {link.label}
            </Link>
          ))}
        </nav>

        <div className="marketing-nav__actions">
          <Link href="/dashboard/playground" className="marketing-nav__ghost">
            Open Playground
          </Link>
          <Link href="/control" className="marketing-nav__signin">
            Sign in
          </Link>
          <button
            ref={menuButtonRef}
            type="button"
            className={`marketing-nav__menu ${menuOpen ? "menu-open" : ""}`}
            onClick={() => setMenuOpen((open) => !open)}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
            aria-controls="marketing-menu"
          >
            <span className="marketing-nav__menu-bar" />
            <span className="marketing-nav__menu-bar" />
            <span className="marketing-nav__menu-bar" />
          </button>
        </div>
      </div>

      {menuOpen && (
        <>
          <button
            type="button"
            className="marketing-nav__scrim"
            aria-label="Close menu"
            onClick={closeMenu}
          />
          <nav
            ref={panelRef}
            id="marketing-menu"
            className="marketing-nav__panel"
            aria-label="Mobile navigation"
          >
            {NAV_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="marketing-nav__panel-link"
                onClick={closeMenu}
              >
                {link.label}
              </Link>
            ))}
            <Link href="/dashboard/playground" className="marketing-nav__panel-cta" onClick={closeMenu}>
              Open Playground
            </Link>
            <Link href="/control" className="marketing-nav__panel-fill" onClick={closeMenu}>
              Sign in
            </Link>
          </nav>
        </>
      )}
    </header>
  );
}
