"use client";

import { useEffect } from "react";
import { Button, Card } from "@/components/ui";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const details = `${error.message}\n${error.digest ? `digest: ${error.digest}\n` : ""}${error.stack ?? ""}`;

  return (
    <div className="flex flex-col items-center justify-center py-20">
      <Card className="max-w-lg text-center">
        <h1 className="type-headline-small text-on-surface">Something broke</h1>
        <p className="mt-2 type-body-medium text-on-surface-variant">
          The console hit an unexpected error. The gateway is probably still running.
        </p>
        {error.digest ? (
          <p className="mt-2 font-mono text-[12px] text-on-surface-variant">Request id: {error.digest}</p>
        ) : null}
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button icon="refresh" onClick={reset}>
            Try again
          </Button>
          <Button
            variant="outlined"
            icon="content_copy"
            onClick={() => void navigator.clipboard.writeText(details)}
          >
            Copy details
          </Button>
        </div>
      </Card>
    </div>
  );
}
