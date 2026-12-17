/** The ModelRouter logo mark, taken from the favicon. Decorative: the link or label around it carries the name. */
export function BrandMark({ className }: { className?: string }) {
  return <img src="/favicon.svg" alt="" aria-hidden="true" className={className} draggable={false} />;
}
