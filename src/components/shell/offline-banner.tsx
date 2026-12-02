"use client";

import { useEffect, useRef } from "react";
import { Button, Icon } from "@/components/ui";
import { ApiError } from "@/lib/api/client";
import { useStatus } from "@/lib/api/queries";
import { useOnline } from "@/lib/hooks/use-online";

export function OfflineBanner() {
  const online = useOnline();
  const status = useStatus();
  const { refetch } = status;
  const delay = useRef(2_000);

  const gatewayDown = status.isError && status.error instanceof ApiError && status.error.status === 0;
  const down = !online || gatewayDown;

  // Back off from 2 s to 30 s while the gateway stays unreachable.
  useEffect(() => {
    if (!down) {
      delay.current = 2_000;
      return;
    }
    let cancelled = false;
    let timer = 0;
    const attempt = () => {
      timer = window.setTimeout(() => {
        if (cancelled) return;
        void refetch();
        delay.current = Math.min(delay.current * 2, 30_000);
        attempt();
      }, delay.current);
    };
    attempt();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [down, refetch]);

  if (!down) return null;

  return (
    <div
      role="status"
      className="sticky top-16 z-20 flex flex-wrap items-center gap-2 bg-error-container px-4 py-2 text-on-error-container"
    >
      <Icon name="cloud_off" size={20} />
      <span className="type-body-medium">
        {online ? "Can't reach the gateway. Retrying in the background." : "You're offline. Changes are paused."}
      </span>
      <Button
        size="sm"
        variant="text"
        className="ml-auto text-on-error-container"
        loading={status.isFetching}
        onClick={() => void refetch()}
      >
        Retry now
      </Button>
    </div>
  );
}
