import { cn } from "../lib/cn.js";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * A long list that only draws the rows on screen (plus a few either side), scrolling with the page like any
 * other list here. Rows may differ in height: each is measured once drawn, `estimate` is only the first guess.
 * Styled like the app's card lists (rounded border, a line between rows). Below `threshold` rows it's a plain
 * list: nothing to save, and it then also works inside a sheet (which scrolls itself, not the page).
 */
export function VirtualList<T>(props: VirtualListProps<T>) {
  if (props.items.length < (props.threshold ?? 100)) {
    const { items, rowKey, className, "aria-label": label, children } = props;
    return (
      <ul aria-label={label} className={cn("divide-y divide-border overflow-hidden rounded-xl border border-border bg-card", className)}>
        {items.map((item) => (
          <li key={rowKey(item)}>{children(item)}</li>
        ))}
      </ul>
    );
  }
  return <Virtual {...props} />;
}

export type VirtualListProps<T> = {
  items: readonly T[];
  rowKey(item: T): string | number;
  estimate?: number;
  threshold?: number;
  className?: string;
  "aria-label"?: string;
  children(item: T): ReactNode;
};

function Virtual<T>({
  items,
  rowKey,
  estimate = 60,
  className,
  "aria-label": label,
  children,
}: VirtualListProps<T>) {
  const ref = useRef<HTMLUListElement>(null);
  // Where the list starts on the page: the virtualizer counts window scroll from there.
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setOffset((ref.current?.getBoundingClientRect().top ?? 0) + window.scrollY);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, []);
  const virtualizer = useWindowVirtualizer({
    count: items.length,
    estimateSize: () => estimate,
    overscan: 8,
    scrollMargin: offset,
    getItemKey: (index) => rowKey(items[index]!),
  });
  const rows = virtualizer.getVirtualItems();
  return (
    <ul
      ref={ref}
      aria-label={label}
      className={cn("relative overflow-hidden rounded-xl border border-border bg-card", className)}
      style={{ height: virtualizer.getTotalSize() }}
    >
      {rows.map((row) => (
        <li
          key={row.key}
          data-index={row.index}
          ref={virtualizer.measureElement}
          aria-setsize={items.length}
          aria-posinset={row.index + 1}
          className={cn("absolute inset-x-0 top-0", row.index > 0 && "border-t border-border")}
          style={{ transform: `translateY(${row.start - virtualizer.options.scrollMargin}px)` }}
        >
          {children(items[row.index]!)}
        </li>
      ))}
    </ul>
  );
}
