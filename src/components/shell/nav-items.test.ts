import { describe, expect, it } from "vitest";
import { NAV_ITEMS, isNavItemActive } from "./nav-items";

describe("isNavItemActive", () => {
  it("marks Home active only on the dashboard root", () => {
    expect(isNavItemActive("/dashboard", "/dashboard")).toBe(true);
    expect(isNavItemActive("/dashboard", "/")).toBe(true);
    expect(isNavItemActive("/dashboard", "/dashboard/models")).toBe(false);
    expect(isNavItemActive("/dashboard", "/dashboard/playground")).toBe(false);
  });

  it("keeps Activity under Home", () => {
    expect(isNavItemActive("/dashboard", "/dashboard/activity")).toBe(true);
    expect(isNavItemActive("/dashboard", "/dashboard/activity/req_1")).toBe(true);
    expect(isNavItemActive("/dashboard", "/dashboard/benchmarks")).toBe(false);
  });

  it("has exactly five destinations with Benchmarks fifth", () => {
    expect(NAV_ITEMS).toHaveLength(5);
    expect(NAV_ITEMS.at(-1)?.href).toBe("/dashboard/benchmarks");
    expect(NAV_ITEMS.some((item) => item.href.includes("activity"))).toBe(false);
  });

  it("marks a section active for itself and its children", () => {
    expect(isNavItemActive("/dashboard/models", "/dashboard/models")).toBe(true);
    expect(isNavItemActive("/dashboard/models", "/dashboard/models/openai/gpt")).toBe(true);
    expect(isNavItemActive("/dashboard/models", "/dashboard/modeling")).toBe(false);
    expect(isNavItemActive("/dashboard/models", "/dashboard")).toBe(false);
  });
});
