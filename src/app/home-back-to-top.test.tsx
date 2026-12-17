import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeBackToTop } from "./home-back-to-top";

describe("HomeBackToTop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(window, "scrollY", { value: 0, writable: true, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, writable: true, configurable: true });
    window.scrollTo = vi.fn();
    window.matchMedia = vi.fn().mockReturnValue({ matches: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("stays hidden at the top, shows on scroll, and fades away after 3 seconds", () => {
    const { container } = render(<HomeBackToTop />);
    const btn = container.querySelector("button.home-goto-top") as HTMLButtonElement;
    expect(btn.getAttribute("data-visible")).toBe("false");
    expect(btn.getAttribute("aria-hidden")).toBe("true");

    Object.defineProperty(window, "scrollY", { value: 480, writable: true, configurable: true });
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(screen.getByRole("button", { name: "Go to top" }).getAttribute("data-visible")).toBe("true");

    act(() => {
      vi.advanceTimersByTime(2900);
    });
    expect(btn.getAttribute("data-visible")).toBe("true");

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(btn.getAttribute("data-visible")).toBe("false");
  });

  it("lifts cleanly above the marketing footer when scrolled to the bottom", () => {
    const footer = document.createElement("footer");
    footer.className = "marketing-footer";
    footer.getBoundingClientRect = () =>
      ({
        top: 680,
        bottom: 800,
        left: 0,
        right: 1280,
        width: 1280,
        height: 120,
        x: 0,
        y: 680,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(footer);

    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    const { container } = render(<HomeBackToTop />);
    const btn = container.querySelector("button.home-goto-top") as HTMLButtonElement;

    Object.defineProperty(window, "scrollY", { value: 2400, writable: true, configurable: true });
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });

    // window.innerHeight (800) - footer.top (680) = 120 in view; 120 + 16 gap - 24 base = 112px lift
    expect(btn.style.getPropertyValue("--goto-top-lift")).toBe("112.0px");
  });

  it("scrolls smoothly to top on click", () => {
    render(<HomeBackToTop />);
    Object.defineProperty(window, "scrollY", { value: 600, writable: true, configurable: true });
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });

    const btn = screen.getByRole("button", { name: "Go to top" });
    fireEvent.click(btn);
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });
});
