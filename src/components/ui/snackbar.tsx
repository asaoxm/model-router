"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "./icon";

export interface SnackOptions {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Seconds on screen. Settings saves use 4 s; undoable destructive actions use 6 s. */
  duration?: number;
}

interface Snack extends SnackOptions {
  id: number;
  duration: number;
}

interface SnackbarContextValue {
  show: (options: SnackOptions) => void;
}

const SnackbarContext = createContext<SnackbarContextValue | null>(null);

export function SnackbarProvider({ children }: { children: ReactNode }) {
  const [snacks, setSnacks] = useState<Snack[]>([]);
  const counter = useRef(0);

  const dismiss = useCallback((id: number) => {
    setSnacks((current) => current.filter((snack) => snack.id !== id));
  }, []);

  const show = useCallback((options: SnackOptions) => {
    const id = ++counter.current;
    setSnacks((current) => [...current.slice(-1), { ...options, id, duration: options.duration ?? 4 }]);
  }, []);

  const value = useMemo(() => ({ show }), [show]);

  return (
    <SnackbarContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed inset-x-0 bottom-24 z-[85] flex flex-col items-center gap-2 px-4 sm:bottom-6"
      >
        {snacks.map((snack) => (
          <Snackbar key={snack.id} snack={snack} onDismiss={() => dismiss(snack.id)} />
        ))}
      </div>
    </SnackbarContext.Provider>
  );
}

function Snackbar({ snack, onDismiss }: { snack: Snack; onDismiss: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onDismiss, snack.duration * 1000);
    return () => window.clearTimeout(timer);
  }, [onDismiss, snack.duration]);

  return (
    <div
      role="status"
      className="pointer-events-auto flex min-h-12 w-full max-w-[560px] items-center gap-4 rounded-lg bg-inverse-surface px-4 py-3 text-inverse-on-surface shadow-menu"
      style={{ animation: "snack-in 200ms var(--ease-standard)" }}
    >
      <span className="flex-1 type-body-medium">{snack.message}</span>
      {snack.actionLabel ? (
        <button
          type="button"
          onClick={() => {
            snack.onAction?.();
            onDismiss();
          }}
          className="rounded-pill px-3 py-1 type-label-large text-inverse-primary hover:bg-inverse-on-surface/8"
        >
          {snack.actionLabel}
        </button>
      ) : null}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onDismiss}
        className="rounded-pill p-1 hover:bg-inverse-on-surface/8"
      >
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}

export function useSnackbar(): SnackbarContextValue {
  const ctx = useContext(SnackbarContext);
  if (!ctx) throw new Error("useSnackbar must be used inside <SnackbarProvider>");
  return ctx;
}
