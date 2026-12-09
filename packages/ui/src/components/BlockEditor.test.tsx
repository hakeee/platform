import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { BlockEditor, editorListNumbers, renderInline, type EditorBlock } from "./BlockEditor.js";

const pages = [
  { id: 4, title: "Recall", icon: "🐕" },
  { id: 9, title: "Price list", icon: null },
];

let latest: EditorBlock[] = [];
function Editor({ initial = [], ...props }: { initial?: EditorBlock[] } & Partial<Parameters<typeof BlockEditor>[0]>) {
  const [blocks, setBlocks] = useState<EditorBlock[]>(initial);
  latest = blocks;
  return <BlockEditor value={blocks} onChange={setBlocks} pages={pages} {...props} />;
}

const field = () => document.querySelector<HTMLTextAreaElement>("textarea")!;
const shape = () => latest.map((b) => [b.type, b.text, b.indent ?? 0]);
/** Types into the block being edited, the caret at the end. */
const write = (text: string) => fireEvent.change(field(), { target: { value: text } });
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(field(), { key: k, ...init });
const open = (id: string) => fireEvent.mouseDown(document.querySelector(`[data-block="${id}"] [role=textbox]`)!, { button: 0 });

describe("BlockEditor", () => {
  it("shows who else writes where, says where you write, and keeps your text when others' blocks change", () => {
    const initial: EditorBlock[] = [
      { id: "a", type: "paragraph", text: "Intro" },
      { id: "b", type: "paragraph", text: "Steps" },
    ];
    const moved = vi.fn();
    let push: (next: { blocks: EditorBlock[]; marks: Record<string, string> }) => void = () => {};
    function Shared() {
      const [state, setState] = useState({ blocks: initial, marks: { b: "Jan" } as Record<string, string> });
      push = setState;
      latest = state.blocks;
      return <BlockEditor value={state.blocks} onChange={(blocks) => setState((s) => ({ ...s, blocks }))} marks={state.marks} onActiveChange={moved} />;
    }
    render(<Shared />);
    expect(document.querySelector('[data-block="b"] [data-mark]')?.textContent).toBe("Jan");
    expect(document.querySelector('[data-block="a"] [data-mark]')).toBeNull();
    open("a");
    expect(moved).toHaveBeenLastCalledWith("a");
    write("Intro, longer");
    // Another block changes underneath (someone else's save): the block being written keeps its text.
    act(() => push({ blocks: [latest[0]!, { id: "b", type: "paragraph", text: "Steps: one" }], marks: {} }));
    expect(field().value).toBe("Intro, longer");
    expect(document.querySelector('[data-block="b"]')?.textContent).toContain("Steps: one");
    expect(document.querySelector("[data-mark]")).toBeNull();
  });

  it("writes blocks: Enter splits and continues lists, markdown shortcuts change the kind", () => {
    render(<Editor autoFocus />);
    write("Plan for Saturday");
    key("Enter");
    write("- ");
    expect(shape()).toEqual([
      ["paragraph", "Plan for Saturday", 0],
      ["bullet", "", 0],
    ]);
    write("Recall");
    key("Enter");
    write("Lead walking");
    key("Tab");
    expect(shape().slice(1)).toEqual([
      ["bullet", "Recall", 0],
      ["bullet", "Lead walking", 1],
    ]);
    key("Enter");
    // Enter on an empty item steps out a level, then ends the list.
    key("Enter");
    expect(latest.at(-1)).toMatchObject({ type: "bullet", indent: 0 });
    key("Enter");
    expect(latest.at(-1)).toMatchObject({ type: "paragraph", text: "" });
    write("[] ");
    write("Bring treats");
    expect(latest.at(-1)).toMatchObject({ type: "todo", text: "Bring treats", checked: false });
    key("Enter");
    write("---");
    expect(shape().slice(-2)).toEqual([
      ["divider", "", 0],
      ["paragraph", "", 0],
    ]);
  });

  it("changes a block from the / menu, filtered by what's typed", () => {
    render(<Editor autoFocus />);
    write("Recall /head");
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Heading 1", "Heading 2", "Heading 3"]);
    key("ArrowDown");
    key("Enter");
    expect(latest[0]).toMatchObject({ type: "heading2", text: "Recall " });
    expect(screen.queryByRole("listbox")).toBeNull();
    write("Recall /nothing-like-this");
    expect(screen.getByRole("listbox").textContent).toBe("No matches");
    key("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("merges with Backspace, folds toggles and moves blocks with what's under them", () => {
    const initial: EditorBlock[] = [
      { id: "a", type: "toggle", text: "Details" },
      { id: "b", type: "paragraph", text: "Inside", indent: 1 },
      { id: "c", type: "paragraph", text: "After" },
    ];
    render(<Editor initial={initial} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(latest[0]!.collapsed).toBe(true);
    expect(document.querySelector('[data-block="b"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));

    open("c");
    fireEvent.keyDown(field(), { key: "ArrowUp", ctrlKey: true, shiftKey: true });
    expect(latest.map((b) => b.id)).toEqual(["c", "a", "b"]);
    fireEvent.keyDown(field(), { key: "ArrowDown", ctrlKey: true, shiftKey: true });
    expect(latest.map((b) => b.id)).toEqual(["a", "b", "c"]);

    // Backspace at the start: "Inside" steps out, then joins the toggle's text.
    open("b");
    field().setSelectionRange(0, 0);
    key("Backspace");
    expect(latest[1]).toMatchObject({ id: "b", indent: 0 });
    field().setSelectionRange(0, 0);
    key("Backspace");
    expect(shape()).toEqual([
      ["toggle", "DetailsInside", 0],
      ["paragraph", "After", 0],
    ]);
    expect(field().selectionStart).toBe("Details".length);
  });

  it("links pages with [[ and shows them by title, opening them on click", () => {
    const onOpenPage = vi.fn();
    render(<Editor autoFocus onOpenPage={onOpenPage} pageHref={(id) => `/pages/${id}`} />);
    write("See [[rec");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["🐕 Recall"]);
    key("Enter");
    expect(latest[0]!.text).toBe("See [[page:4]]");
    fireEvent.blur(field());
    const link = document.querySelector<HTMLAnchorElement>("[data-mention='4']")!;
    expect(link.textContent).toBe("🐕Recall");
    expect(link.getAttribute("href")).toBe("/pages/4");
    fireEvent.click(link);
    expect(onOpenPage).toHaveBeenCalledWith(4);
  });

  it("turns pasted lines into blocks", () => {
    const parseText = (text: string): EditorBlock[] =>
      text.split("\n").map((line, i) => ({ id: `p${i}`, type: line.startsWith("- ") ? "bullet" : "paragraph", text: line.replace(/^- /, "") }));
    render(<Editor autoFocus parseText={parseText} />);
    fireEvent.paste(field(), { clipboardData: { getData: () => "Intro\n- one\n- two" } });
    expect(shape()).toEqual([
      ["paragraph", "Intro", 0],
      ["bullet", "one", 0],
      ["bullet", "two", 0],
    ]);
  });

  it("reads without editing: toggles still open, nothing changes", () => {
    const onChange = vi.fn();
    render(
      <BlockEditor
        readOnly
        onChange={onChange}
        value={[
          { id: "t", type: "toggle", text: "More", collapsed: true },
          { id: "u", type: "todo", text: "Hidden at first", indent: 1, checked: true },
        ]}
      />,
    );
    expect(screen.queryByText("Hidden at first")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByText("Hidden at first")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeDisabled();
    expect(document.querySelector("textarea")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("renders inline markdown as text, never as HTML, and only safe links", () => {
    const { container } = render(
      <p>
        {renderInline("**Bold** and *it* `code` ~~gone~~ <b>raw</b> [site](https://example.com) [bad](javascript:alert(1)) https://x.cz/a.", {
          pages: new Map(),
          labels: {} as never,
        })}
      </p>,
    );
    expect(container.querySelector("strong")!.textContent).toBe("Bold");
    expect(container.querySelector("em")!.textContent).toBe("it");
    expect(container.querySelector("code")!.textContent).toBe("code");
    expect(container.querySelector("s")!.textContent).toBe("gone");
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain("<b>raw</b>");
    expect([...container.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["https://example.com", "https://x.cz/a"]);
    expect(container.textContent).toContain("[bad](javascript:alert(1))");
    act(() => void 0);
  });

  it("numbers lists past nested blocks", () => {
    expect(editorListNumbers([{ type: "numbered" }, { type: "bullet", indent: 1 }, { type: "numbered" }, { type: "paragraph" }, { type: "numbered" }])).toEqual(
      [1, 0, 2, 0, 1],
    );
  });
});
