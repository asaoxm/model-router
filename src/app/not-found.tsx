import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex flex-col items-center justify-center py-24 text-center">
      <p className="type-label-medium uppercase tracking-wide text-on-surface-variant">404</p>
      <h1 className="mt-2 type-headline-small text-on-surface">That page doesn&apos;t exist</h1>
      <p className="mt-1 max-w-sm type-body-medium text-on-surface-variant">
        Check the address, or jump back to a destination.
      </p>
      <Link
        href="/dashboard"
        className="mt-5 inline-flex h-11 items-center rounded-pill bg-primary px-5 type-label-large text-on-primary hover:bg-primary/90"
      >
        Go to Dashboard
      </Link>
    </div>
  );
}
