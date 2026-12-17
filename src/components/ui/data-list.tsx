"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cn } from "@/lib/utils/cn";
import { Skeleton } from "./progress";

export interface Column<T> {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** Tailwind width utility. Defaults to flex-1. */
  width?: string;
  align?: "start" | "end";
  /** Hide dense columns on small screens instead of scrolling sideways. */
  hideBelow?: "sm" | "md" | "lg";
}

export interface DataListProps<T> {
  rows: T[];
  columns: Column<T>[];
  getRowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  label: string;
  loading?: boolean;
  empty?: ReactNode;
  onEndReached?: () => void;
  estimateSize?: number;
  className?: string;
  rowLabel?: (row: T) => string;
}

/**
 * One virtualized list for both catalogs and logs: a sticky header, a single
 * scroll container, and rows rendered only when visible.
 */
export function DataList<T>({
  rows,
  columns,
  getRowKey,
  onRowClick,
  label,
  loading,
  empty,
  onEndReached,
  estimateSize = 56,
  className,
  rowLabel,
}: DataListProps<T>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // TanStack Virtual returns functions React Compiler cannot memoize safely, so
  // the compiler leaves this component as plain React, which is what we want.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimateSize,
    overscan: 10,
  });

  const virtualItems = virtualizer.getVirtualItems();
  const lastIndex = virtualItems.at(-1)?.index ?? 0;

  useEffect(() => {
    if (onEndReached && rows.length > 0 && lastIndex >= rows.length - 8) onEndReached();
  }, [lastIndex, onEndReached, rows.length]);

  const columnClass = (column: Column<T>) =>
    cn(
      "flex min-w-0 items-center",
      column.width ?? "flex-1",
      column.align === "end" ? "justify-end text-right" : "justify-start",
      column.hideBelow === "sm" && "hidden sm:flex",
      column.hideBelow === "md" && "hidden md:flex",
      column.hideBelow === "lg" && "hidden lg:flex",
    );

  if (!loading && rows.length === 0) {
    return <div className={cn("flex-1", className)}>{empty}</div>;
  }

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)} role="grid" aria-label={label} aria-rowcount={rows.length}>
      <div role="row" aria-rowindex={1} className="flex h-10 shrink-0 items-center gap-4 border-b border-outline-variant px-4">
        {columns.map((column) => (
          <div key={column.key} role="columnheader" className={cn(columnClass(column), "type-label-large text-on-surface-variant")}>
            {column.header}
          </div>
        ))}
      </div>
      {/* Focusable so keyboard users can scroll the virtualized body. */}
      <div ref={scrollRef} role="rowgroup" tabIndex={0} className="m3-scroll min-h-0 flex-1 overflow-auto">
        {loading ? (
          <div className="p-4">
            {Array.from({ length: 8 }).map((_, index) => (
              <div key={index} className="flex items-center gap-4 py-3">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="ml-auto h-4 w-16" />
                <Skeleton className="h-4 w-12" />
              </div>
            ))}
          </div>
        ) : (
          <div role="presentation" style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualItems.map((item) => {
              const row = rows[item.index];
              if (!row) return null;
              return (
                <div
                  key={getRowKey(row)}
                  role="row"
                  aria-rowindex={item.index + 2}
                  tabIndex={onRowClick ? 0 : undefined}
                  aria-label={rowLabel?.(row)}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  onKeyDown={
                    onRowClick
                      ? (event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onRowClick(row);
                          }
                        }
                      : undefined
                  }
                  className={cn(
                    "absolute left-0 top-0 flex w-full items-center gap-4 border-b border-outline-variant/50 px-4",
                    onRowClick && "cursor-pointer hover:bg-surface-container-high/70 focus-visible:bg-surface-container-high",
                  )}
                  style={{ height: item.size, transform: `translateY(${item.start}px)` }}
                >
                  {columns.map((column) => (
                    <div key={column.key} role="cell" className={columnClass(column)}>
                      {column.cell(row)}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
