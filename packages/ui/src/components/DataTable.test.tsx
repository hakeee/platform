import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataTable, compareValues, passesFilter, type DataColumn } from "./DataTable.js";

interface Client {
  id: number;
  name: string;
  city: string;
  paid: number;
  since: string;
  tags: string[];
}

const clients: Client[] = [
  { id: 1, name: "Čermák", city: "Brno", paid: 1200, since: "2025-03-01", tags: ["agility"] },
  { id: 2, name: "Adámková", city: "Praha", paid: 300, since: "2026-01-15", tags: ["puppies", "agility"] },
  { id: 3, name: "Cibulka", city: "Praha", paid: 0, since: "2024-11-30", tags: [] },
  { id: 4, name: "Novák", city: "Ostrava", paid: 4500, since: "2026-06-01", tags: ["scent"] },
];

const columns: DataColumn<Client>[] = [
  { id: "name", header: "Name", value: (c) => c.name, pin: "start" },
  { id: "city", header: "City", value: (c) => c.city, filter: "select" },
  { id: "paid", header: "Paid", value: (c) => c.paid, align: "end", filter: "number", footer: (rows) => rows.reduce((s, c) => s + c.paid, 0) },
  { id: "since", header: "Since", value: (c) => c.since, filter: "date" },
  { id: "tags", header: "Tags", value: (c) => c.tags, filter: "select", hidden: true },
];

const names = () => Array.from(document.querySelectorAll("tbody tr[data-row]")).map((tr) => tr.querySelector("td:nth-child(1)")!.textContent);
const headers = () => Array.from(document.querySelectorAll("thead th[data-column]")).map((th) => th.getAttribute("data-column"));
const openMenu = (user: ReturnType<typeof userEvent.setup>, header: string) => user.click(screen.getByRole("button", { name: `${header}: options` }));

// jsdom lays nothing out: give the scrolling area and rows the sizes a browser would, so the virtualizer draws rows.
const sizes = {
  clientHeight: () => 400,
  clientWidth: () => 1000,
  offsetHeight: (el: HTMLElement) => (el.tagName === "TR" ? 41 : 400),
  offsetWidth: () => 1000,
};
const originals = Object.fromEntries(
  Object.keys(sizes).map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k) ?? Object.getOwnPropertyDescriptor(Element.prototype, k)]),
);
beforeEach(() => {
  for (const [key, size] of Object.entries(sizes))
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      get(this: HTMLElement) {
        return size(this);
      },
    });
});
afterEach(() => {
  for (const [key, descriptor] of Object.entries(originals)) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  }
  window.localStorage.clear();
});

describe("DataTable", () => {
  it("sorts by the locale's alphabet, also by several columns, and searches", async () => {
    const user = userEvent.setup();
    render(<DataTable data={clients} rowKey={(c) => c.id} columns={columns} locale="cs" />);
    expect(screen.getByText("4 rows")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Name" }));
    // Czech: C, Č after it, then N; A first.
    expect(names()).toEqual(["Adámková", "Cibulka", "Čermák", "Novák"]);
    await user.click(screen.getByRole("button", { name: "Name" }));
    expect(names()).toEqual(["Novák", "Čermák", "Cibulka", "Adámková"]);
    expect(document.querySelector('th[data-column="name"]')).toHaveAttribute("aria-sort", "descending");

    // City, then paid within a city (Shift+click adds a column).
    await user.click(screen.getByRole("button", { name: "City" }));
    await user.keyboard("{Shift>}");
    await user.click(screen.getByRole("button", { name: "Paid" }));
    await user.keyboard("{/Shift}");
    expect(names()).toEqual(["Čermák", "Novák", "Cibulka", "Adámková"]);
    expect(document.querySelector('th[data-column="paid"]')!.textContent).toContain("2"); // second sort key

    await user.type(screen.getByRole("searchbox", { name: "Search" }), "praha cib");
    expect(names()).toEqual(["Cibulka"]);
    expect(screen.getByText("1 of 4 rows")).toBeInTheDocument();
  });

  it("filters columns by value, number and date range, and totals what's shown", async () => {
    const user = userEvent.setup();
    render(<DataTable data={clients} rowKey={(c) => c.id} columns={columns} />);
    const footer = () => document.querySelector("tfoot")!.textContent;
    expect(footer()).toContain("6000");

    await openMenu(user, "City");
    await user.click(within(screen.getByRole("dialog")).getByText("Praha"));
    expect(names().sort()).toEqual(["Adámková", "Cibulka"]);
    expect(footer()).toContain("300");
    await user.keyboard("{Escape}");

    await openMenu(user, "Paid");
    await user.type(screen.getByRole("spinbutton", { name: "Paid: From" }), "100");
    expect(names()).toEqual(["Adámková"]);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /Clear filters \(2\)/ }));
    expect(names()).toHaveLength(4);

    await openMenu(user, "Since");
    fireEvent.change(screen.getByLabelText("Since: From"), { target: { value: "2026-01-01" } });
    expect(names().sort()).toEqual(["Adámková", "Novák"]);
  });

  it("hides, shows, moves, pins and resizes columns, remembers it, and resets", async () => {
    const user = userEvent.setup();
    const onViewChange = vi.fn();
    const { unmount } = render(<DataTable data={clients} rowKey={(c) => c.id} columns={columns} stateKey="clients" onViewChange={onViewChange} />);
    expect(headers()).toEqual(["name", "city", "paid", "since"]);

    await user.click(screen.getByRole("button", { name: "Columns" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Tags" }));
    await user.keyboard("{Escape}");
    expect(headers()).toContain("tags");

    await openMenu(user, "City");
    await user.click(screen.getByRole("button", { name: /Move right/ }));
    expect(headers()).toEqual(["name", "paid", "city", "since", "tags"]);
    await user.click(screen.getByRole("button", { name: "Hide column" }));
    expect(headers()).not.toContain("city");

    await openMenu(user, "Since");
    await user.click(screen.getByRole("button", { name: "Pin to the end" }));
    const since = document.querySelector<HTMLElement>('th[data-column="since"]')!;
    expect(since.style.position).toBe("sticky");
    expect(since.style.right).toBe("0px");
    expect(headers().at(-1)).toBe("since");
    await user.keyboard("{Escape}");

    const handle = screen.getByRole("separator", { name: "Resize Name" });
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(document.querySelector<HTMLElement>('th[data-column="name"]')!.style.width).toBe("192px");

    expect(onViewChange).toHaveBeenLastCalledWith(expect.objectContaining({ columnSizing: { name: 192 }, columnPinning: { start: ["name"], end: ["since"] } }));
    unmount();
    render(<DataTable data={clients} rowKey={(c) => c.id} columns={columns} stateKey="clients" />);
    expect(headers()).toEqual(["name", "paid", "tags", "since"]);
    expect(document.querySelector<HTMLElement>('th[data-column="name"]')!.style.width).toBe("192px");

    await user.click(screen.getByRole("button", { name: "Columns" }));
    await user.click(screen.getByRole("menuitem", { name: "Reset view" }));
    expect(headers()).toEqual(["name", "city", "paid", "since"]);
  });

  it("selects rows for bulk actions, runs row actions and pins rows to the top", async () => {
    const user = userEvent.setup();
    const email = vi.fn();
    const open = vi.fn();
    const remove = vi.fn();
    const onRowClick = vi.fn();
    render(
      <DataTable
        data={clients}
        rowKey={(c) => c.id}
        columns={columns}
        bulkActions={[{ id: "email", label: "Email them", onSelect: email }]}
        rowActions={[
          { id: "open", label: "Open", quick: true, onSelect: open },
          { id: "remove", label: "Remove", destructive: true, onSelect: remove, disabled: (c) => c.paid > 0 },
        ]}
        pinnableRows
        onRowClick={onRowClick}
      />,
    );
    const row = (id: number) => document.querySelector<HTMLElement>(`tr[data-row="${id}"]`)!;

    await user.click(within(row(2)).getByRole("checkbox", { name: "Select row" }));
    await user.click(within(row(4)).getByRole("checkbox", { name: "Select row" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Select all" })).toHaveAttribute("data-state", "indeterminate");
    await user.click(screen.getByRole("button", { name: "Email them" }));
    expect(email.mock.calls[0]![0].map((c: Client) => c.id).sort()).toEqual([2, 4]);
    await user.click(screen.getByRole("checkbox", { name: "Select all" }));
    expect(screen.getByText("4 selected")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(onRowClick).not.toHaveBeenCalled(); // checkboxes aren't row clicks

    await user.click(within(row(3)).getByRole("button", { name: "Open" }));
    expect(open).toHaveBeenCalledWith(clients[2]);
    await user.click(within(row(1)).getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: "Remove" })).toHaveAttribute("data-disabled");
    await user.keyboard("{Escape}");
    await user.click(within(row(3)).getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(remove).toHaveBeenCalledWith(clients[2]);

    await user.click(within(row(4)).getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Pin to the top" }));
    expect(document.querySelector('thead tr[data-row="4"]')).not.toBeNull();
    expect(document.querySelector('tbody tr[data-row="4"]')).toBeNull();

    await user.click(row(1).querySelector("td:nth-child(2)")!);
    expect(onRowClick).toHaveBeenCalledWith(clients[0]);
  });

  it("draws only the rows on screen", () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ id: i, name: `Client ${i}`, city: "Brno", paid: i, since: "2026-01-01", tags: [] }));
    render(<DataTable data={many} rowKey={(c) => c.id} columns={columns} height={400} />);
    const drawn = document.querySelectorAll("tbody tr[data-row]").length;
    expect(drawn).toBeGreaterThan(5);
    expect(drawn).toBeLessThan(60);
    expect(screen.getByText("5000 rows")).toBeInTheDocument();
    expect(document.querySelector("tbody")!.style.height).toBe(`${5000 * 41}px`);
    act(() => void 0);
  });

  it("compares and filters values the way people expect", () => {
    const compare = compareValues(new Intl.Collator("cs", { numeric: true, sensitivity: "base" }));
    expect(["Žena", "Zebra", "Čáp", "Cesta", ""].sort(compare)).toEqual(["Cesta", "Čáp", "Zebra", "Žena", ""]);
    expect(["Lekce 10", "Lekce 9"].sort(compare)).toEqual(["Lekce 9", "Lekce 10"]);
    expect([10, 9, null, 100].sort(compare)).toEqual([9, 10, 100, null]);
    expect(passesFilter("text", "Čermák", "cerm")).toBe(true);
    expect(passesFilter("select", ["puppies", "agility"], ["agility"])).toBe(true);
    expect(passesFilter("number", 50, [undefined, "40"])).toBe(false);
    expect(passesFilter("date", "2026-03-04T10:00:00Z", ["2026-03-04", "2026-03-04"])).toBe(true);
  });
});
