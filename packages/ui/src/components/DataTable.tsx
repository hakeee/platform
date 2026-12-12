import {
  columnFilteringFeature,
  columnOrderingFeature,
  columnPinningFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createFilteredRowModel,
  createSortedRowModel,
  rowPinningFeature,
  rowSelectionFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type Column,
  type ColumnDef,
  type Row,
  type RowData,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ChevronDown, Columns3, Ellipsis, EyeOff, Funnel, Pin, PinOff, RotateCcw, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { matchesSearch } from "../lib/text.js";
import { Button } from "./Button.js";
import { Checkbox } from "./Checkbox.js";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./DropdownMenu.js";
import { Input } from "./Input.js";
import { Popover, PopoverContent, PopoverTrigger } from "./Popover.js";

/** How a column is filtered: text contains, one of its values, a number range or a date range. */
export type DataFilter = "text" | "select" | "number" | "date";

export interface DataColumn<T> {
  id: string;
  header: string;
  /** The value sorted, filtered and searched on, and shown when there's no `cell`. Without it the column only shows `cell`. */
  value?(row: T): unknown;
  cell?(row: T): ReactNode;
  /** Pixels; default 160. People resize within `minWidth` and `maxWidth`. */
  width?: number;
  minWidth?: number;
  maxWidth?: number;
  /** Numbers and money: `end`. */
  align?: "start" | "center" | "end";
  /** Default: when it has a `value`. */
  sortable?: boolean;
  /** Default `text` when it has a `value`; `false` for none. */
  filter?: DataFilter | false;
  /** The choices of a `select` filter; default the column's own values. */
  options?: readonly { value: string; label: ReactNode }[];
  /** Default true. */
  hideable?: boolean;
  /** Hidden until someone shows it. */
  hidden?: boolean;
  /** Sticky at the start or end while scrolling sideways (people can pin and unpin too). */
  pin?: "start" | "end";
  /** Under the column, over the rows shown (after filters): a sum, a count. Sticks to the bottom. */
  footer?(rows: readonly T[]): ReactNode;
  /** Sorting; default numbers by size, dates by time and text by the locale's alphabet. */
  compare?(a: unknown, b: unknown): number;
}

export interface RowAction<T> {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect(row: T): void;
  /** Also a button in the actions column (with its `icon`), not only in the row's menu. */
  quick?: boolean;
  destructive?: boolean;
  hidden?(row: T): boolean;
  disabled?(row: T): boolean;
}

export interface BulkAction<T> {
  id: string;
  label: string;
  onSelect(rows: T[]): void;
  destructive?: boolean;
}

/** What people arrange and what `stateKey` remembers: sort, column order, widths, hidden and pinned columns, pinned rows. */
export interface DataTableView {
  sorting: { id: string; desc: boolean }[];
  columnOrder: string[];
  columnSizing: Record<string, number>;
  columnVisibility: Record<string, boolean>;
  columnPinning: { start: string[]; end: string[] };
  rowPinning: { top: string[]; bottom: string[] };
}

export interface DataTableLabels {
  search: string;
  columns: string;
  resetView: string;
  clearFilters: string;
  rows(shown: number, total: number): string;
  selected(count: number): string;
  clearSelection: string;
  selectAll: string;
  selectRow: string;
  columnMenu(header: string): string;
  sortAscending: string;
  sortDescending: string;
  clearSort: string;
  filter: string;
  clearFilter: string;
  from: string;
  to: string;
  noValues: string;
  moveLeft: string;
  moveRight: string;
  pinStart: string;
  pinEnd: string;
  unpin: string;
  hide: string;
  resize(header: string): string;
  actions: string;
  moreActions: string;
  pinRow: string;
  unpinRow: string;
  empty: string;
}

const LABELS: DataTableLabels = {
  search: "Search",
  columns: "Columns",
  resetView: "Reset view",
  clearFilters: "Clear filters",
  rows: (shown, total) => (shown === total ? `${total} rows` : `${shown} of ${total} rows`),
  selected: (count) => `${count} selected`,
  clearSelection: "Clear selection",
  selectAll: "Select all",
  selectRow: "Select row",
  columnMenu: (header) => `${header}: options`,
  sortAscending: "Sort ascending",
  sortDescending: "Sort descending",
  clearSort: "Clear sort",
  filter: "Filter",
  clearFilter: "Clear filter",
  from: "From",
  to: "To",
  noValues: "No values",
  moveLeft: "Move left",
  moveRight: "Move right",
  pinStart: "Pin to the start",
  pinEnd: "Pin to the end",
  unpin: "Unpin",
  hide: "Hide column",
  resize: (header) => `Resize ${header}`,
  actions: "Actions",
  moreActions: "More actions",
  pinRow: "Pin to the top",
  unpinRow: "Unpin row",
  empty: "Nothing to show.",
};

const features = tableFeatures({
  columnFilteringFeature,
  rowSortingFeature,
  columnOrderingFeature,
  columnPinningFeature,
  columnSizingFeature,
  columnResizingFeature,
  columnVisibilityFeature,
  rowSelectionFeature,
  rowPinningFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
});
type Features = typeof features;
type TRow<T extends RowData> = Row<Features, T>;
type TColumn<T extends RowData> = Column<Features, T, unknown>;

const SELECT = "_select";
const ACTIONS = "_actions";
const special = (id: string) => id === SELECT || id === ACTIONS;

/** Text of a value for searching and text filters. */
const textOf = (value: unknown): string =>
  value == null ? "" : Array.isArray(value) ? value.map(textOf).join(" ") : value instanceof Date ? value.toISOString() : String(value);

const empty = (value: unknown) => value == null || value === "" || (Array.isArray(value) && value.length === 0);

/** Numbers by size, dates by time, the rest by the locale's alphabet (numbers inside text too); empty last. */
export function compareValues(collator: Intl.Collator) {
  return (a: unknown, b: unknown): number => {
    if (empty(a) || empty(b)) return empty(a) === empty(b) ? 0 : empty(a) ? 1 : -1;
    if (typeof a === "number" && typeof b === "number") return a - b;
    if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
    if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
    return collator.compare(textOf(a), textOf(b));
  };
}

/** Whether a value passes a column filter of the given kind. */
export function passesFilter(kind: DataFilter, value: unknown, filter: unknown): boolean {
  if (kind === "text") return matchesSearch(String(filter ?? ""), textOf(value));
  if (kind === "select") {
    const wanted = filter as string[];
    const values = Array.isArray(value) ? value.map(textOf) : [textOf(value)];
    return values.some((v) => wanted.includes(v));
  }
  const [from, to] = filter as [unknown, unknown];
  if (kind === "number") {
    const n = typeof value === "number" ? value : Number(value);
    if (empty(value) || Number.isNaN(n)) return false;
    return (from == null || from === "" || n >= Number(from)) && (to == null || to === "" || n <= Number(to));
  }
  const day = value instanceof Date ? value.toISOString().slice(0, 10) : textOf(value).slice(0, 10);
  if (!day) return false;
  return (!from || day >= String(from)) && (!to || day <= String(to));
}

const filterEmpty = (kind: DataFilter, filter: unknown) =>
  kind === "text"
    ? !String(filter ?? "").trim()
    : kind === "select"
      ? !(filter as string[] | undefined)?.length
      : !(filter as unknown[] | undefined)?.some((v) => v !== undefined && v !== "");

function readStored(key: string | undefined): Partial<DataTableView> {
  if (!key || typeof window === "undefined") return {};
  try {
    return JSON.parse(window.localStorage.getItem(`hakeee-ui-table:${key}`) ?? "{}") as Partial<DataTableView>;
  } catch {
    return {};
  }
}

/**
 * A table for many rows: only the rows on screen are drawn, so thousands
 * scroll smoothly. People sort (Shift+click for several columns), filter each
 * column, search, resize, reorder (drag a header, or its menu), hide and pin
 * columns, and pin rows to the top. Selection with bulk actions, per-row
 * actions (quick ones as buttons in a sticky actions column), footers that
 * stick to the bottom, and the header sticks to the top. With `stateKey` the
 * arrangement is remembered in the browser; `onViewChange` saves it elsewhere.
 *
 * ```tsx
 * <DataTable data={clients} rowKey={(c) => c.id} stateKey="clients"
 *   columns={[
 *     { id: "name", header: "Name", value: (c) => c.name, pin: "start", width: 200 },
 *     { id: "city", header: "City", value: (c) => c.city, filter: "select" },
 *     { id: "paid", header: "Paid", value: (c) => c.paid, align: "end", filter: "number", footer: (rows) => sum(rows) },
 *   ]}
 *   rowActions={[{ id: "open", label: "Open", icon: <ExternalLink />, quick: true, onSelect: open }]}
 *   bulkActions={[{ id: "email", label: "Email", onSelect: emailAll }]} />
 * ```
 */
export function DataTable<T extends RowData>({
  data,
  rowKey,
  columns,
  rowActions = [],
  bulkActions = [],
  selectable = bulkActions.length > 0,
  onSelectionChange,
  onRowClick,
  search = true,
  pinnableRows = false,
  stateKey,
  initialView,
  onViewChange,
  height = "70vh",
  rowHeight = 41,
  locale,
  labels: labelOverrides,
  toolbar,
  emptyText,
  className,
  "aria-label": ariaLabel,
}: {
  data: readonly T[];
  rowKey(row: T): string | number;
  columns: readonly DataColumn<T>[];
  rowActions?: readonly RowAction<T>[];
  bulkActions?: readonly BulkAction<T>[];
  /** Checkboxes per row; default when there are bulk actions. */
  selectable?: boolean;
  onSelectionChange?(rows: T[]): void;
  onRowClick?(row: T): void;
  /** A search box over every column with a value. */
  search?: boolean;
  /** Rows can be pinned to the top from their menu. */
  pinnableRows?: boolean;
  /** Remembers the arrangement in this browser under this name. */
  stateKey?: string;
  initialView?: Partial<DataTableView>;
  onViewChange?(view: DataTableView): void;
  /** Of the scrolling area (the header and footer stick inside it). */
  height?: number | string;
  /** First guess per row; rows are measured once drawn. */
  rowHeight?: number;
  locale?: string;
  labels?: Partial<DataTableLabels>;
  /** Next to the search box: the page's own buttons. */
  toolbar?: ReactNode;
  emptyText?: ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  const labels = { ...LABELS, ...labelOverrides };
  const collator = useMemo(() => new Intl.Collator(locale, { numeric: true, sensitivity: "base" }), [locale]);
  const compare = useMemo(() => compareValues(collator), [collator]);
  const byId = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);
  const quick = rowActions.filter((a) => a.quick);
  // Quick actions as buttons, then a menu with every action (and pinning).
  const hasActions = rowActions.length > 0 || pinnableRows;
  const actionsWidth = 16 + quick.length * 32 + 32;

  const defs = useMemo<ColumnDef<Features, T, unknown>[]>(() => {
    const out: ColumnDef<Features, T, unknown>[] = [];
    if (selectable)
      out.push({
        id: SELECT,
        header: labels.selectAll,
        size: 40,
        enableSorting: false,
        enableColumnFilter: false,
        enableHiding: false,
        enableResizing: false,
        enablePinning: false,
      });
    for (const c of columns) {
      const kind = c.filter ?? (c.value ? "text" : false);
      out.push({
        id: c.id,
        header: c.header,
        ...(c.value ? { accessorFn: (row: T) => c.value!(row) } : {}),
        size: c.width ?? 160,
        minSize: c.minWidth ?? 60,
        maxSize: c.maxWidth ?? 800,
        enableSorting: c.sortable ?? !!c.value,
        enableColumnFilter: !!c.value && kind !== false,
        enableHiding: c.hideable ?? true,
        sortUndefined: false,
        sortFn: (a: TRow<T>, b: TRow<T>, id: string) => (c.compare ?? compare)(a.getValue(id), b.getValue(id)),
        ...(kind
          ? {
              filterFn: Object.assign((row: TRow<T>, id: string, filter: unknown) => passesFilter(kind, row.getValue(id), filter), {
                autoRemove: (filter: unknown) => filterEmpty(kind, filter),
              }),
            }
          : {}),
      } as ColumnDef<Features, T, unknown>);
    }
    if (hasActions)
      out.push({
        id: ACTIONS,
        header: labels.actions,
        size: actionsWidth,
        enableSorting: false,
        enableColumnFilter: false,
        enableHiding: false,
        enableResizing: false,
        enablePinning: false,
      });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns, selectable, hasActions, actionsWidth, compare]);

  // The arrangement: given, remembered, or from the columns.
  const defaults = (): DataTableView => ({
    sorting: [],
    columnOrder: [],
    columnSizing: {},
    columnVisibility: Object.fromEntries(columns.filter((c) => c.hidden).map((c) => [c.id, false])),
    columnPinning: { start: columns.filter((c) => c.pin === "start").map((c) => c.id), end: columns.filter((c) => c.pin === "end").map((c) => c.id) },
    rowPinning: { top: [], bottom: [] },
    ...initialView,
  });
  const [initial] = useState(() => ({ ...defaults(), ...readStored(stateKey) }));
  /** The selection and actions columns stay outermost, whatever is pinned. */
  const withSpecial = (pinning: DataTableView["columnPinning"]) => ({
    start: [...(selectable ? [SELECT] : []), ...pinning.start.filter((id) => !special(id))],
    end: [...pinning.end.filter((id) => !special(id)), ...(hasActions ? [ACTIONS] : [])],
  });

  const [query, setQuery] = useState("");
  const searched = useMemo(() => {
    const q = query.trim();
    if (!q) return data;
    const valued = columns.filter((c) => c.value);
    return data.filter((row) => matchesSearch(q, ...valued.map((c) => textOf(c.value!(row)))));
  }, [data, columns, query]);

  const table = useTable({
    features,
    data: searched,
    columns: defs,
    getRowId: (row: T) => String(rowKey(row)),
    columnResizeMode: "onChange",
    enableMultiSort: true,
    sortDescFirst: false,
    enableRowPinning: pinnableRows,
    keepPinnedRows: true,
    initialState: { ...initial, columnPinning: withSpecial(initial.columnPinning), columnFilters: [], rowSelection: {} },
  });
  const state = table.state;

  const view: DataTableView = {
    sorting: state.sorting,
    columnOrder: state.columnOrder,
    columnSizing: state.columnSizing,
    columnVisibility: state.columnVisibility,
    columnPinning: { start: state.columnPinning.start.filter((id) => !special(id)), end: state.columnPinning.end.filter((id) => !special(id)) },
    rowPinning: state.rowPinning,
  };
  const viewJson = JSON.stringify(view);
  const firstView = useRef(viewJson);
  useEffect(() => {
    if (viewJson === firstView.current) return;
    firstView.current = viewJson;
    if (stateKey)
      try {
        window.localStorage.setItem(`hakeee-ui-table:${stateKey}`, viewJson);
      } catch {
        // Private mode: kept for this page only.
      }
    onViewChange?.(JSON.parse(viewJson) as DataTableView);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewJson]);

  const selectionJson = JSON.stringify(state.rowSelection);
  const selectedRows = () => table.getSelectedRowModel().rows.map((r) => r.original);
  const firstSelection = useRef(selectionJson);
  useEffect(() => {
    if (selectionJson === firstSelection.current) return;
    firstSelection.current = selectionJson;
    onSelectionChange?.(selectedRows());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionJson]);

  const resetView = () => {
    const d = defaults();
    table.setSorting(d.sorting);
    table.setColumnOrder(d.columnOrder);
    table.setColumnSizing(d.columnSizing);
    table.setColumnVisibility(d.columnVisibility);
    table.setColumnPinning(withSpecial(d.columnPinning));
  };

  /** Column ids in their current order, hidden ones included. */
  const order = () => {
    const all = table.getAllLeafColumns().map((c) => c.id);
    return [...state.columnOrder.filter((id) => all.includes(id)), ...all.filter((id) => !state.columnOrder.includes(id))];
  };
  const moveColumn = (id: string, target: string, after: boolean) => {
    if (id === target) return;
    const ids = order().filter((x) => x !== id);
    ids.splice(ids.indexOf(target) + (after ? 1 : 0), 0, id);
    table.setColumnOrder(ids);
  };
  /** Next to its visible neighbour in the same region (start-pinned, middle, end-pinned). */
  const shiftColumn = (column: TColumn<T>, by: -1 | 1) => {
    const region = column.getIsPinned() || "center";
    const peers = table.getVisibleLeafColumns().filter((c) => (c.getIsPinned() || "center") === region && !special(c.id));
    const neighbour = peers[peers.findIndex((c) => c.id === column.id) + by];
    if (neighbour) moveColumn(column.id, neighbour.id, by > 0);
  };
  const pinColumn = (column: TColumn<T>, to: "start" | "end" | false) => {
    const p = state.columnPinning;
    const start = p.start.filter((id) => id !== column.id);
    const end = p.end.filter((id) => id !== column.id);
    table.setColumnPinning(withSpecial({ start: to === "start" ? [...start, column.id] : start, end: to === "end" ? [column.id, ...end] : end }));
  };

  // --- rows on screen ------------------------------------------------------------------
  const top = table.getTopRows();
  const bottom = table.getBottomRows();
  const center = table.getCenterRows();
  const shown = table.getRowModel().rows.map((r) => r.original);
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLTableSectionElement>(null);
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => setMargin(body.current?.offsetTop ?? 0), [top.length]);
  const virtualizer = useVirtualizer({
    count: center.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    overscan: 10,
    scrollMargin: margin,
    getItemKey: (i) => center[i]!.id,
    initialRect: { width: 1024, height: typeof height === "number" ? height : 600 },
  });

  const columnsShown = table.getVisibleLeafColumns();
  const hasFooter = columnsShown.some((c) => byId.get(c.id)?.footer);
  const filters = state.columnFilters.length;
  const selectedCount = Object.keys(state.rowSelection).length;
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);

  const pinStyle = (column: TColumn<T>): CSSProperties => {
    const pin = column.getIsPinned();
    const width = column.getSize();
    if (pin === "start") return { width, position: "sticky", left: column.getStart("start"), zIndex: 1 };
    if (pin === "end") return { width, position: "sticky", right: column.getAfter("end"), zIndex: 1 };
    return { width };
  };
  const edge = (column: TColumn<T>) =>
    cn(
      column.getIsPinned() === "start" && column.getIsLastColumn("start") && "shadow-[inset_-1px_0_0_var(--border)]",
      column.getIsPinned() === "end" && column.getIsFirstColumn("end") && "shadow-[inset_1px_0_0_var(--border)]",
    );
  const alignOf = (id: string) => {
    const a = byId.get(id)?.align;
    return a === "end" ? "justify-end text-right" : a === "center" ? "justify-center text-center" : "";
  };

  /** The cells of a row in the order the table shows them, with room left between the middle and the end-pinned ones. */
  const cellsOf = (row: TRow<T>) => [...row.getStartVisibleCells(), ...row.getCenterVisibleCells(), null, ...row.getEndVisibleCells()];

  const renderCell = (row: TRow<T>, column: TColumn<T>): ReactNode => {
    if (column.id === SELECT)
      return (
        <Checkbox
          aria-label={labels.selectRow}
          checked={row.getIsSelected()}
          disabled={!row.getCanSelect()}
          onCheckedChange={(v) => row.toggleSelected(v === true)}
        />
      );
    if (column.id === ACTIONS) return <RowActions row={row} actions={rowActions} quick={quick} pinnable={pinnableRows} labels={labels} />;
    const def = byId.get(column.id)!;
    if (def.cell) return def.cell(row.original);
    const value = row.getValue(column.id);
    if (empty(value)) return <span className="text-muted-foreground">—</span>;
    if (typeof value === "number") return value.toLocaleString(locale);
    if (Array.isArray(value)) return value.map(textOf).join(", ");
    if (value instanceof Date) return value.toLocaleDateString(locale);
    return textOf(value);
  };

  const rowClasses = (row: TRow<T>) =>
    cn(
      "group/row flex w-full border-b border-border [--row-bg:var(--card)] hover:[--row-bg:color-mix(in_oklch,var(--muted)_70%,var(--card))]",
      row.getIsSelected() &&
        "[--row-bg:color-mix(in_oklch,var(--primary)_10%,var(--card))] hover:[--row-bg:color-mix(in_oklch,var(--primary)_14%,var(--card))]",
      onRowClick && "cursor-pointer",
    );
  const click = (row: TRow<T>) => (event: { target: EventTarget }) => {
    if (!onRowClick || (event.target as Element).closest("button, a, input, label, select, textarea, [role=checkbox], [role=menuitem]")) return;
    onRowClick(row.original);
  };
  const tr = (row: TRow<T>, extra?: { index: number; start: number }) => (
    <tr
      key={row.id}
      data-row={row.id}
      data-index={extra?.index}
      data-selected={row.getIsSelected() || undefined}
      data-pinned={row.getIsPinned() || undefined}
      ref={extra ? virtualizer.measureElement : undefined}
      aria-selected={selectable ? row.getIsSelected() : undefined}
      className={cn(rowClasses(row), extra && "absolute left-0 top-0")}
      style={extra ? { transform: `translateY(${extra.start - margin}px)` } : undefined}
      tabIndex={onRowClick ? 0 : undefined}
      onClick={click(row)}
      onKeyDown={onRowClick ? (e) => e.key === "Enter" && e.target === e.currentTarget && onRowClick(row.original) : undefined}
    >
      {cellsOf(row).map((cell) =>
        cell === null ? (
          <td key="_rest" aria-hidden className="flex-1 bg-[var(--row-bg)]" />
        ) : (
          <td
            key={cell.id}
            className={cn(
              "flex min-w-0 shrink-0 items-center bg-[var(--row-bg)] px-3 py-2 text-sm",
              alignOf(cell.column.id),
              edge(cell.column),
              special(cell.column.id) && "px-2",
            )}
            style={pinStyle(cell.column)}
          >
            <div className="min-w-0 truncate">{renderCell(row, cell.column)}</div>
          </td>
        ),
      )}
    </tr>
  );

  const headerCell = (column: TColumn<T>) => {
    const header = table.getFlatHeaders().find((h) => h.column.id === column.id)!;
    if (column.id === SELECT)
      return (
        <th key={column.id} className={cn("flex shrink-0 items-center bg-muted px-2", edge(column))} style={pinStyle(column)}>
          <Checkbox
            aria-label={labels.selectAll}
            checked={table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? "indeterminate" : false}
            onCheckedChange={(v) => table.toggleAllPageRowsSelected(v === true)}
          />
        </th>
      );
    if (column.id === ACTIONS)
      return (
        <th key={column.id} className={cn("flex shrink-0 items-center bg-muted px-2", edge(column))} style={pinStyle(column)}>
          <span className="sr-only">{labels.actions}</span>
        </th>
      );
    const def = byId.get(column.id)!;
    const sorted = column.getIsSorted();
    const sortIndex = state.sorting.length > 1 && sorted ? column.getSortIndex() + 1 : null;
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("text/x-column")) return;
      e.preventDefault();
      const box = e.currentTarget.getBoundingClientRect();
      setDrop({ id: column.id, after: e.clientX > box.left + box.width / 2 });
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      const id = e.dataTransfer.getData("text/x-column");
      const dragged = table.getColumn(id);
      if (dragged && (dragged.getIsPinned() || "center") === (column.getIsPinned() || "center")) moveColumn(id, column.id, drop?.after ?? false);
      setDrop(null);
    };
    const resize = (e: KeyboardEvent) => {
      const by = e.key === "ArrowLeft" ? -16 : e.key === "ArrowRight" ? 16 : 0;
      if (!by) return;
      e.preventDefault();
      const size = Math.max(def.minWidth ?? 60, Math.min(def.maxWidth ?? 800, column.getSize() + by));
      table.setColumnSizing((s) => ({ ...s, [column.id]: size }));
    };
    return (
      <th
        key={column.id}
        data-column={column.id}
        aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
        className={cn(
          "group/head relative flex shrink-0 items-center gap-1 bg-muted py-1.5 pl-3 pr-1 text-left text-xs font-medium text-muted-foreground",
          alignOf(column.id),
          edge(column),
          drop?.id === column.id && (drop.after ? "shadow-[inset_-2px_0_0_var(--primary)]" : "shadow-[inset_2px_0_0_var(--primary)]"),
        )}
        style={pinStyle(column)}
        onDragOver={onDragOver}
        onDragLeave={() => setDrop(null)}
        onDrop={onDrop}
      >
        <span
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData("text/x-column", column.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => setDrop(null)}
          className={cn("flex min-w-0 flex-1 cursor-grab items-center gap-1", def.align === "end" && "justify-end")}
        >
          {column.getCanSort() ? (
            <button
              type="button"
              className="flex min-w-0 items-center gap-1 bg-transparent p-0 font-medium text-inherit hover:text-foreground"
              onClick={(e) => column.toggleSorting(undefined, e.shiftKey)}
            >
              <span className="truncate">{def.header}</span>
              {sorted === "asc" ? <ArrowUp className="h-3.5 w-3.5 shrink-0" /> : sorted === "desc" ? <ArrowDown className="h-3.5 w-3.5 shrink-0" /> : null}
              {sortIndex && <span className="tabular-nums">{sortIndex}</span>}
            </button>
          ) : (
            <span className="truncate">{def.header}</span>
          )}
          {column.getIsFiltered() && <Funnel aria-hidden className="h-3 w-3 shrink-0 text-primary" />}
        </span>
        <ColumnMenu
          column={column}
          def={def}
          data={data}
          collator={collator}
          labels={labels}
          onShift={(by) => shiftColumn(column, by)}
          onPin={(to) => pinColumn(column, to)}
        />
        {column.getCanResize() && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={labels.resize(def.header)}
            aria-valuenow={column.getSize()}
            aria-valuemin={def.minWidth ?? 60}
            aria-valuemax={def.maxWidth ?? 800}
            tabIndex={0}
            data-resize={column.id}
            onMouseDown={header.getResizeHandler()}
            onTouchStart={header.getResizeHandler()}
            onDoubleClick={() => column.resetSize()}
            onKeyDown={resize}
            className={cn(
              "absolute inset-y-0 right-0 z-[2] w-1.5 cursor-col-resize touch-none select-none hover:bg-primary/40 focus-visible:bg-primary focus-visible:outline-none",
              column.getIsResizing() && "bg-primary",
            )}
          />
        )}
      </th>
    );
  };

  const headCells = [...table.getStartVisibleLeafColumns(), ...table.getCenterVisibleLeafColumns(), null, ...table.getEndVisibleLeafColumns()];
  const items = virtualizer.getVirtualItems();
  const total = data.length;

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center gap-2">
        {selectedCount > 0 ? (
          <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label={labels.selected(selectedCount)}>
            <span className="text-sm font-medium">{labels.selected(selectedCount)}</span>
            {bulkActions.map((a) => (
              <Button key={a.id} size="sm" variant={a.destructive ? "destructive" : "secondary"} onClick={() => a.onSelect(selectedRows())}>
                {a.label}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => table.resetRowSelection(true)}>
              {labels.clearSelection}
            </Button>
          </div>
        ) : (
          search && (
            <Input
              type="search"
              aria-label={labels.search}
              placeholder={labels.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-9 w-full sm:w-56"
            />
          )
        )}
        {filters > 0 && (
          <Button size="sm" variant="ghost" onClick={() => table.resetColumnFilters(true)}>
            <X className="h-4 w-4" />
            {labels.clearFilters} ({filters})
          </Button>
        )}
        <span className="text-sm text-muted-foreground" aria-live="polite">
          {labels.rows(shown.length, total)}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {toolbar}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="secondary">
                <Columns3 className="h-4 w-4" />
                {labels.columns}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuLabel>{labels.columns}</DropdownMenuLabel>
              {order()
                .map((id) => table.getColumn(id)!)
                .filter((c) => !special(c.id) && c.getCanHide())
                .map((c) => (
                  <DropdownMenuCheckboxItem
                    key={c.id}
                    checked={c.getIsVisible()}
                    onCheckedChange={(v) => c.toggleVisibility(v === true)}
                    onSelect={(e) => e.preventDefault()}
                  >
                    {byId.get(c.id)!.header}
                  </DropdownMenuCheckboxItem>
                ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={resetView}>
                <RotateCcw />
                {labels.resetView}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div ref={scroller} className="relative overflow-auto rounded-xl border border-border bg-card" style={{ maxHeight: height }}>
        <table aria-label={ariaLabel} aria-rowcount={shown.length + 1} className="grid w-full border-collapse" style={{ minWidth: table.getTotalSize() }}>
          <thead className="sticky top-0 z-[3] grid">
            <tr className="flex w-full border-b border-border bg-muted">
              {headCells.map((column) => (column === null ? <th key="_rest" aria-hidden className="flex-1 bg-muted" /> : headerCell(column)))}
            </tr>
            {top.map((row) => tr(row))}
          </thead>
          <tbody ref={body} className="relative grid" style={{ height: center.length ? virtualizer.getTotalSize() : undefined }}>
            {shown.length === 0 && (
              <tr className="flex w-full">
                <td className="flex-1 px-3 py-8 text-center text-sm text-muted-foreground">{emptyText ?? labels.empty}</td>
              </tr>
            )}
            {items.map((item) => tr(center[item.index]!, { index: item.index, start: item.start }))}
          </tbody>
          {(bottom.length > 0 || hasFooter) && (
            <tfoot className="sticky bottom-0 z-[3] grid">
              {bottom.map((row) => tr(row))}
              {hasFooter && (
                <tr className="flex w-full border-t border-border bg-muted text-sm font-medium [--row-bg:var(--muted)]">
                  {headCells.map((column) =>
                    column === null ? (
                      <td key="_rest" aria-hidden className="flex-1 bg-muted" />
                    ) : (
                      <td
                        key={column.id}
                        className={cn("flex shrink-0 items-center bg-muted px-3 py-2", alignOf(column.id), edge(column))}
                        style={pinStyle(column)}
                      >
                        {byId.get(column.id)?.footer?.(shown)}
                      </td>
                    ),
                  )}
                </tr>
              )}
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

function RowActions<T extends RowData>({
  row,
  actions,
  quick,
  pinnable,
  labels,
}: {
  row: TRow<T>;
  actions: readonly RowAction<T>[];
  quick: readonly RowAction<T>[];
  pinnable: boolean;
  labels: DataTableLabels;
}) {
  const visible = actions.filter((a) => !a.hidden?.(row.original));
  const pinned = row.getIsPinned();
  return (
    <div className="flex items-center gap-0.5">
      {quick
        .filter((a) => !a.hidden?.(row.original))
        .map((a) => (
          <Button
            key={a.id}
            size="icon"
            variant="ghost"
            className={cn("h-8 w-8", a.destructive && "text-destructive")}
            aria-label={a.label}
            title={a.label}
            disabled={a.disabled?.(row.original)}
            onClick={() => a.onSelect(row.original)}
          >
            {a.icon ?? a.label.slice(0, 1)}
          </Button>
        ))}
      {(visible.length > 0 || pinnable) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={labels.moreActions} title={labels.moreActions}>
              <Ellipsis className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {visible.map((a) => (
              <DropdownMenuItem key={a.id} destructive={a.destructive} disabled={a.disabled?.(row.original)} onSelect={() => a.onSelect(row.original)}>
                {a.icon}
                {a.label}
              </DropdownMenuItem>
            ))}
            {pinnable && (
              <>
                {visible.length > 0 && <DropdownMenuSeparator />}
                <DropdownMenuItem onSelect={() => row.pin(pinned ? false : "top")}>
                  {pinned ? <PinOff /> : <Pin />}
                  {pinned ? labels.unpinRow : labels.pinRow}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** A column's options: sort, filter, move, pin and hide. */
function ColumnMenu<T extends RowData>({
  column,
  def,
  data,
  collator,
  labels,
  onShift,
  onPin,
}: {
  column: TColumn<T>;
  def: DataColumn<T>;
  data: readonly T[];
  collator: Intl.Collator;
  labels: DataTableLabels;
  onShift(by: -1 | 1): void;
  onPin(to: "start" | "end" | false): void;
}) {
  const kind = column.getCanFilter() ? (def.filter ?? "text") : false;
  const sorted = column.getIsSorted();
  const pinned = column.getIsPinned();
  const item =
    "flex w-full items-center gap-2 rounded-sm bg-transparent px-2 py-1.5 text-left text-sm text-foreground hover:bg-accent disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={labels.columnMenu(def.header)}
          className={cn(
            "flex h-6 w-6 shrink-0 items-center justify-center rounded bg-transparent p-0 text-muted-foreground hover:bg-accent hover:text-foreground data-[state=open]:bg-accent",
            !column.getIsFiltered() && "opacity-60 group-hover/head:opacity-100 focus-visible:opacity-100",
          )}
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-1" aria-label={labels.columnMenu(def.header)}>
        {column.getCanSort() && (
          <>
            <button type="button" className={item} aria-pressed={sorted === "asc"} onClick={() => column.toggleSorting(false)}>
              <ArrowUp />
              {labels.sortAscending}
            </button>
            <button type="button" className={item} aria-pressed={sorted === "desc"} onClick={() => column.toggleSorting(true)}>
              <ArrowDown />
              {labels.sortDescending}
            </button>
            {sorted && (
              <button type="button" className={item} onClick={() => column.clearSorting()}>
                <X />
                {labels.clearSort}
              </button>
            )}
            <div className="-mx-1 my-1 h-px bg-border" />
          </>
        )}
        {kind && (
          <>
            <div className="space-y-2 px-2 py-1.5">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                {labels.filter}
                {column.getIsFiltered() && (
                  <button type="button" className="bg-transparent p-0 text-xs text-primary hover:underline" onClick={() => column.setFilterValue(undefined)}>
                    {labels.clearFilter}
                  </button>
                )}
              </div>
              <FilterEditor kind={kind} column={column} def={def} data={data} collator={collator} labels={labels} />
            </div>
            <div className="-mx-1 my-1 h-px bg-border" />
          </>
        )}
        <button type="button" className={item} onClick={() => onShift(-1)}>
          ← {labels.moveLeft}
        </button>
        <button type="button" className={item} onClick={() => onShift(1)}>
          → {labels.moveRight}
        </button>
        {pinned !== "start" && (
          <button type="button" className={item} onClick={() => onPin("start")}>
            <Pin />
            {labels.pinStart}
          </button>
        )}
        {pinned !== "end" && (
          <button type="button" className={item} onClick={() => onPin("end")}>
            <Pin />
            {labels.pinEnd}
          </button>
        )}
        {pinned && (
          <button type="button" className={item} onClick={() => onPin(false)}>
            <PinOff />
            {labels.unpin}
          </button>
        )}
        {column.getCanHide() && (
          <button type="button" className={item} onClick={() => column.toggleVisibility(false)}>
            <EyeOff />
            {labels.hide}
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}

function FilterEditor<T extends RowData>({
  kind,
  column,
  def,
  data,
  collator,
  labels,
}: {
  kind: DataFilter;
  column: TColumn<T>;
  def: DataColumn<T>;
  data: readonly T[];
  collator: Intl.Collator;
  labels: DataTableLabels;
}) {
  const value = column.getFilterValue();
  if (kind === "text")
    return (
      <Input
        autoFocus
        aria-label={`${labels.filter}: ${def.header}`}
        className="h-8"
        value={String(value ?? "")}
        onChange={(e) => column.setFilterValue(e.target.value)}
      />
    );
  if (kind === "select") {
    const options =
      def.options ??
      [
        ...new Set(
          data.flatMap((row) => {
            const v = def.value!(row);
            return (Array.isArray(v) ? v : [v]).filter((x) => !empty(x)).map(textOf);
          }),
        ),
      ]
        .sort(collator.compare)
        .slice(0, 200)
        .map((v) => ({ value: v, label: v }));
    const chosen = (value as string[] | undefined) ?? [];
    if (!options.length) return <p className="text-xs text-muted-foreground">{labels.noValues}</p>;
    return (
      <div className="max-h-56 space-y-1 overflow-y-auto">
        {options.map((o) => (
          <label key={o.value} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={chosen.includes(o.value)}
              onCheckedChange={(v) => column.setFilterValue(v === true ? [...chosen, o.value] : chosen.filter((x) => x !== o.value))}
            />
            <span className="truncate">{o.label}</span>
          </label>
        ))}
      </div>
    );
  }
  const [from, to] = (value as [string | undefined, string | undefined] | undefined) ?? [undefined, undefined];
  const type = kind === "number" ? "number" : "date";
  return (
    <div className="grid grid-cols-2 gap-2">
      <Input
        type={type}
        aria-label={`${def.header}: ${labels.from}`}
        placeholder={labels.from}
        className="h-8"
        value={from ?? ""}
        onChange={(e) => column.setFilterValue([e.target.value || undefined, to])}
      />
      <Input
        type={type}
        aria-label={`${def.header}: ${labels.to}`}
        placeholder={labels.to}
        className="h-8"
        value={to ?? ""}
        onChange={(e) => column.setFilterValue([from, e.target.value || undefined])}
      />
    </div>
  );
}
