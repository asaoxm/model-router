import { catalogStats } from "../generated/stats";
import { formatCount } from "../lib/format";

const ORDER = ["tiny", "small", "medium", "large", "frontier"] as const;
const LABELS: Record<(typeof ORDER)[number], string> = {
  tiny: "Tiny",
  small: "Small",
  medium: "Medium",
  large: "Large",
  frontier: "Frontier",
};

export function CatalogChart() {
  const classes = catalogStats.sizeClasses;
  const total = classes ? ORDER.reduce((sum, key) => sum + (classes[key] ?? 0), 0) : 0;
  if (!classes || total === 0) return null;

  const max = Math.max(...ORDER.map((key) => classes[key] ?? 0));

  return (
    <section id="catalog" className="section page" aria-labelledby="catalog-title">
      <header className="section__head">
        <p className="eyebrow">Catalog shape</p>
        <h2 id="catalog-title" className="type-headline">
          More than a list of names
        </h2>
        <p className="type-body-large muted">
          Models are grouped into size classes so routing policy can talk about tiers. The class comes from the model
          name or its output price — it is routing metadata, not a benchmark result.
        </p>
      </header>

      <figure className="chart">
        <figcaption className="chart__caption type-label-medium">
          {formatCount(total)} models by size class, from the generated catalog report
        </figcaption>
        <div className="chart__bars">
          {ORDER.map((key) => {
            const value = classes[key] ?? 0;
            const width = max === 0 ? 0 : Math.max(4, Math.round((value / max) * 100));
            return (
              <div key={key} className="chart__row">
                <span className="chart__label type-label-large">{LABELS[key]}</span>
                <span className="chart__track">
                  <span className="chart__bar" style={{ width: `${width}%` }} aria-hidden="true" />
                </span>
                <span className="chart__value type-label-large">{formatCount(value)}</span>
              </div>
            );
          })}
        </div>
      </figure>
    </section>
  );
}
