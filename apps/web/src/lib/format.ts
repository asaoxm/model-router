const number = new Intl.NumberFormat("en-US");

export function formatCount(value: number | null | undefined): string | null {
  return typeof value === "number" && Number.isFinite(value) ? number.format(value) : null;
}
