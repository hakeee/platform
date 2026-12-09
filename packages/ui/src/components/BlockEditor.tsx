import { ChevronRight, FileText, GripVertical, Plus } from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { cn } from "../lib/cn.js";
import { matchesSearch } from "../lib/text.js";
import { Checkbox } from "./Checkbox.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "./DropdownMenu.js";

export const EDITOR_BLOCK_TYPES = [
  "paragraph",
  "heading1",
  "heading2",
  "heading3",
  "bullet",
  "numbered",
  "todo",
  "toggle",
  "quote",
  "callout",
  "code",
  "divider",
  "page",
] as const;
export type EditorBlockType = (typeof EDITOR_BLOCK_TYPES)[number];

/**
 * One block: Notion-style content is a flat list of these; nesting is
 * `indent`. Inline markdown in `text` (**bold**, *italic*, `code`,
 * ~~struck~~, [label](https://…)) and page links `[[page:12]]`.
 */
export interface EditorBlock {
  id: string;
  type: EditorBlockType;
  text: string;
  indent?: number;
  checked?: boolean;
  collapsed?: boolean;
  icon?: string;
  pageId?: number;
}

/** A page `[[` links and `page` blocks can point at. */
export interface EditorPage {
  id: number;
  title: string;
  icon?: string | null;
}

export interface BlockEditorLabels {
  editor: string;
  /** In an empty block being edited. */
  placeholder: string;
  types: Record<EditorBlockType, string>;
  handle: string;
  turnInto: string;
  duplicate: string;
  remove: string;
  moveUp: string;
  moveDown: string;
  expand: string;
  collapse: string;
  noMatches: string;
  linkToPage: string;
  newPage(title: string): string;
  untitled: string;
  missingPage: string;
  changeIcon: string;
  addBelow: string;
}

const LABELS: BlockEditorLabels = {
  editor: "Page content",
  placeholder: "Type / for commands",
  types: {
    paragraph: "Text",
    heading1: "Heading 1",
    heading2: "Heading 2",
    heading3: "Heading 3",
    bullet: "Bulleted list",
    numbered: "Numbered list",
    todo: "To-do",
    toggle: "Toggle",
    quote: "Quote",
    callout: "Callout",
    code: "Code",
    divider: "Divider",
    page: "Link to page",
  },
  handle: "Drag to move, click for options",
  turnInto: "Turn into",
  duplicate: "Duplicate",
  remove: "Delete",
  moveUp: "Move up",
  moveDown: "Move down",
  expand: "Open",
  collapse: "Close",
  noMatches: "No matches",
  linkToPage: "Link to page",
  newPage: (title) => (title ? `New page “${title}”` : "New page"),
  untitled: "Untitled",
  missingPage: "Page not found",
  changeIcon: "Change icon",
  addBelow: "Add a block below",
};

/** Extra words the / menu matches. */
const ALIASES: Record<EditorBlockType, string> = {
  paragraph: "text plain p",
  heading1: "h1 title #",
  heading2: "h2 subtitle ##",
  heading3: "h3 ###",
  bullet: "ul list bullets -",
  numbered: "ol list numbers 1.",
  todo: "checkbox task check []",
  toggle: "collapse details fold",
  quote: "blockquote >",
  callout: "note tip warning info",
  code: "pre snippet ```",
  divider: "hr line rule ---",
  page: "link mention [[",
};
const TEXT_TYPES = EDITOR_BLOCK_TYPES.filter((t) => t !== "divider" && t !== "page");
/** Enter in these continues the same kind of block. */
const CONTINUES = new Set<EditorBlockType>(["bullet", "numbered", "todo"]);
const CALLOUT_ICONS = ["💡", "⚠️", "✅", "❗", "📌", "ℹ️", "🐾"];

let counter = 0;
export const newEditorBlockId = () => `${Date.now().toString(36)}${(counter++ % 1296).toString(36).padStart(2, "0")}${Math.random().toString(36).slice(2, 6)}`;
const blank = (type: EditorBlockType = "paragraph", indent = 0): EditorBlock => ({ id: newEditorBlockId(), type, text: "", ...(indent ? { indent } : {}) });

const indentOf = (b: EditorBlock) => b.indent ?? 0;
/** The blocks under `index` (indented more, right after it). */
function subtreeEnd(blocks: readonly EditorBlock[], index: number): number {
  let end = index + 1;
  while (end < blocks.length && indentOf(blocks[end]!) > indentOf(blocks[index]!)) end++;
  return end;
}
/** Which blocks show: those under a collapsed toggle don't. */
function visibleIndexes(blocks: readonly EditorBlock[], collapsed: (b: EditorBlock) => boolean = (b) => !!b.collapsed): number[] {
  const out: number[] = [];
  for (let i = 0; i < blocks.length; i++) {
    out.push(i);
    if (blocks[i]!.type === "toggle" && collapsed(blocks[i]!)) i = subtreeEnd(blocks, i) - 1;
  }
  return out;
}
/** Each block's number in its numbered list (0 for others); blocks nested in between don't restart it. */
export function editorListNumbers(blocks: readonly Pick<EditorBlock, "type" | "indent">[]): number[] {
  const counters: number[] = [];
  return blocks.map((b) => {
    const indent = b.indent ?? 0;
    counters.length = indent + 1;
    counters[indent] = b.type === "numbered" ? (counters[indent] ?? 0) + 1 : 0;
    return counters[indent]!;
  });
}

// --- inline markdown ----------------------------------------------------------------

const INLINE =
  /\[\[page:(\d+)\]\]|\*\*(.+?)\*\*|~~(.+?)~~|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|(?<![\w*])\*(?!\s)(.+?)\*(?!\w)|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]])/g;
const safeUrl = (url: string) => /^(https?:|mailto:)/i.test(url);

interface InlineContext {
  pages: ReadonlyMap<number, EditorPage>;
  labels: BlockEditorLabels;
  pageHref?(id: number): string | undefined;
  onOpenPage?(id: number): void;
}

/**
 * Inline markdown as React nodes (never HTML), each run marked with
 * `data-from`, its offset in the source, so a click lands the caret where it
 * was clicked.
 */
export function renderInline(text: string, context: InlineContext, base = 0): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  const plain = (from: number, to: number) => {
    if (to > from)
      out.push(
        <span key={`t${base + from}`} data-from={base + from}>
          {text.slice(from, to)}
        </span>,
      );
  };
  for (const m of text.matchAll(INLINE)) {
    const at = m.index!;
    plain(last, at);
    const key = `m${base + at}`;
    const [whole, page, bold, strike, code, label, url, italic, bare] = m;
    if (page) {
      const id = Number(page);
      const target = context.pages.get(id);
      const href = context.pageHref?.(id);
      out.push(
        <a
          key={key}
          href={href ?? "#"}
          data-mention={id}
          contentEditable={false}
          className={cn(
            "mx-0.5 inline-flex items-baseline gap-1 rounded px-1 font-medium underline decoration-border underline-offset-4 hover:bg-accent",
            !target && "text-muted-foreground line-through",
          )}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey) return;
            e.preventDefault();
            e.stopPropagation();
            context.onOpenPage?.(id);
          }}
        >
          <span aria-hidden>{target?.icon || "📄"}</span>
          {target ? target.title || context.labels.untitled : context.labels.missingPage}
        </a>,
      );
    } else if (bold) out.push(<strong key={key}>{renderInline(bold, context, base + at + 2)}</strong>);
    else if (strike) out.push(<s key={key}>{renderInline(strike, context, base + at + 2)}</s>);
    else if (italic) out.push(<em key={key}>{renderInline(italic, context, base + at + 1)}</em>);
    else if (code)
      out.push(
        <code key={key} data-from={base + at + 1} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">
          {code}
        </code>,
      );
    else if (label && url)
      out.push(
        safeUrl(url) ? (
          <a
            key={key}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-4"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {renderInline(label, context, base + at + 1)}
          </a>
        ) : (
          <span key={key} data-from={base + at}>
            {whole}
          </span>
        ),
      );
    else if (bare)
      out.push(
        <a
          key={key}
          href={bare}
          target="_blank"
          rel="noopener noreferrer"
          data-from={base + at}
          className="text-primary underline underline-offset-4"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {bare}
        </a>,
      );
    last = at + whole.length;
  }
  plain(last, text.length);
  return out;
}

/** Where in the source a click on rendered text was, from the run's `data-from`. */
function caretFromClick(event: ReactMouseEvent, length: number): number {
  const doc = document as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(event.clientX, event.clientY);
    if (p) ({ offsetNode: node, offset } = p);
  } else if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(event.clientX, event.clientY);
    if (r) [node, offset] = [r.startContainer, r.startOffset];
  }
  const run = (node?.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element | null))?.closest<HTMLElement>("[data-from]");
  return run ? Math.min(length, Number(run.dataset.from) + offset) : length;
}

// --- the editor ---------------------------------------------------------------------

type Menu = { kind: "slash" | "mention" | "pick"; blockId: string; start: number; query: string; index: number };
type Command = { key: string; label: string; hint?: string; run(): void };

/**
 * A Notion-style editor for a page's blocks: click anywhere to write, Enter
 * for a new block, `/` for every kind of block, markdown shortcuts as you
 * type (`# `, `- `, `1. `, `[] `, `> `, ``` and `---`), `[[` to link a page,
 * Tab to nest, toggles that fold, drag the handle (or Ctrl+Shift+↑/↓) to move
 * a block with what's under it, Ctrl+B/I/E for bold, italic and code. Pasted
 * text with several lines becomes blocks (`parseText`, e.g. a markdown
 * reader). Controlled: `onChange` gets every edit; save as the app likes.
 */
export function BlockEditor({
  value,
  onChange,
  readOnly = false,
  pages = [],
  pageHref,
  onOpenPage,
  onCreatePage,
  parseText,
  labels: labelOverrides,
  autoFocus = false,
  marks,
  onActiveChange,
  className,
}: {
  value: readonly EditorBlock[];
  onChange?(blocks: EditorBlock[]): void;
  readOnly?: boolean;
  /** For `[[` links and page blocks: what they're called and their icons. */
  pages?: readonly EditorPage[];
  pageHref?(id: number): string | undefined;
  onOpenPage?(id: number): void;
  /** "New page" in the `[[` and / menus: creates it and returns its id. */
  onCreatePage?(title: string): Promise<number | undefined> | number | undefined;
  /** Pasted text with several lines, as blocks; default a paragraph per line. */
  parseText?(text: string): EditorBlock[];
  labels?: Partial<BlockEditorLabels>;
  autoFocus?: boolean;
  /** Something to show beside blocks, by id: who else is writing there, when several people edit a page. */
  marks?: Readonly<Record<string, ReactNode>>;
  /** The block being written in, or null: to tell the others where you are. */
  onActiveChange?(blockId: string | null): void;
  className?: string;
}) {
  const labels: BlockEditorLabels = { ...LABELS, ...labelOverrides, types: { ...LABELS.types, ...labelOverrides?.types } };
  const [first] = useState(() => blank());
  const blocks: readonly EditorBlock[] = value.length ? value : [first];
  const [active, setActive] = useState<string | null>(null);
  const activeChanged = useRef(onActiveChange);
  activeChanged.current = onActiveChange;
  useEffect(() => activeChanged.current?.(active), [active]);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  /** Toggles opened or closed while reading (read-only): not saved. */
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const isCollapsed = (b: EditorBlock) => (readOnly ? (folds[b.id] ?? !!b.collapsed) : !!b.collapsed);
  const fields = useRef(new Map<string, HTMLTextAreaElement | HTMLElement>());
  const keep = (id: string) => (el: HTMLElement | null) => {
    if (el) fields.current.set(id, el);
    else fields.current.delete(id);
  };
  const focusRequest = useRef<{ id: string; at: number | "start" | "end" } | null>(null);
  const pageMap = new Map(pages.map((p) => [p.id, p]));
  const context: InlineContext = { pages: pageMap, labels, pageHref, onOpenPage };
  const numbers = editorListNumbers(blocks);

  const emit = (next: EditorBlock[]) => onChange?.(next);
  const focus = (id: string, at: number | "start" | "end" = "end") => {
    focusRequest.current = { id, at };
    setActive(id);
  };
  useLayoutEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    const el = fields.current.get(request.id);
    if (!el) return;
    focusRequest.current = null;
    el.focus();
    if (el instanceof HTMLTextAreaElement) {
      const at = request.at === "start" ? 0 : request.at === "end" ? el.value.length : Math.min(request.at, el.value.length);
      el.setSelectionRange(at, at);
    }
  });
  useLayoutEffect(() => {
    if (autoFocus && !readOnly) focus(blocks[0]!.id, "end");
    // Only when the editor appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const indexOf = (id: string) => blocks.findIndex((b) => b.id === id);
  const update = (id: string, patch: Partial<EditorBlock>) => emit(blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  const insertAfter = (index: number, block: EditorBlock, focusAt: number | "start" | "end" = "start") => {
    const next = [...blocks];
    next.splice(index + 1, 0, block);
    emit(next);
    focus(block.id, focusAt);
  };
  const removeAt = (index: number) => emit(blocks.filter((_, i) => i !== index));
  /** Moves the block at `index` and its subtree by one sibling up or down. */
  const shift = (index: number, by: -1 | 1) => {
    const end = subtreeEnd(blocks, index);
    const chunk = blocks.slice(index, end);
    const rest = [...blocks.slice(0, index), ...blocks.slice(end)];
    let at: number;
    if (by < 0) {
      let prev = index - 1;
      while (prev > 0 && indentOf(rest[prev]!) > indentOf(chunk[0]!)) prev--;
      if (prev < 0) return;
      at = prev;
    } else {
      if (index >= rest.length) return;
      at = subtreeEnd(rest, index);
    }
    rest.splice(at, 0, ...chunk);
    emit(rest);
    focus(chunk[0]!.id, "end");
  };
  /** Moves the block `id` and its subtree before or after `target` (its subtree), taking the target's indent. */
  const moveTo = (id: string, target: string, after: boolean) => {
    const from = indexOf(id);
    const end = subtreeEnd(blocks, from);
    if (blocks.slice(from, end).some((b) => b.id === target)) return;
    const chunk = blocks.slice(from, end);
    const rest = [...blocks.slice(0, from), ...blocks.slice(end)];
    const t = rest.findIndex((b) => b.id === target);
    const at = after ? subtreeEnd(rest, t) : t;
    const by = indentOf(rest[t]!) - indentOf(chunk[0]!);
    rest.splice(at, 0, ...chunk.map((b) => ({ ...b, indent: Math.max(0, Math.min(6, indentOf(b) + by)) })));
    emit(rest);
  };
  const reindent = (index: number, by: -1 | 1) => {
    const block = blocks[index]!;
    const max = index === 0 ? 0 : indentOf(blocks[index - 1]!) + 1;
    const to = Math.max(0, Math.min(6, max, indentOf(block) + by));
    const delta = to - indentOf(block);
    if (!delta) return;
    const end = subtreeEnd(blocks, index);
    emit(blocks.map((b, i) => (i >= index && i < end ? { ...b, indent: Math.max(0, indentOf(b) + delta) } : b)));
    focusRequest.current = { id: block.id, at: (fields.current.get(block.id) as HTMLTextAreaElement | undefined)?.selectionStart ?? "end" };
  };
  const setType = (index: number, type: EditorBlockType, extra: Partial<EditorBlock> = {}) => {
    const b = blocks[index]!;
    const next: EditorBlock = {
      id: b.id,
      type,
      text: type === "divider" ? "" : b.text,
      ...(b.indent ? { indent: b.indent } : {}),
      ...(type === "callout" ? { icon: b.icon ?? "💡" } : {}),
      ...extra,
    };
    const list = blocks.map((x, i) => (i === index ? next : x));
    if (type === "divider" && index === blocks.length - 1) {
      const after = blank("paragraph", indentOf(b));
      emit([...list, after]);
      focus(after.id, "start");
    } else {
      emit(list);
      focus(b.id, "end");
    }
  };

  // --- menus -------------------------------------------------------------------------
  const commandsFor = (m: Menu): Command[] => {
    const index = indexOf(m.blockId);
    const strip = () => {
      const b = blocks[index]!;
      return b.text.slice(0, m.start) + b.text.slice(m.start + 1 + (m.kind === "mention" ? 1 : 0) + m.query.length);
    };
    if (m.kind === "slash") {
      const types: Command[] = EDITOR_BLOCK_TYPES.map((type) => ({
        key: type,
        label: type === "page" ? labels.linkToPage : labels.types[type],
        hint: ALIASES[type],
        run: () => {
          const text = strip();
          if (type === "page") {
            emit(blocks.map((b, i) => (i === index ? { ...b, text } : b)));
            setMenu({ kind: "pick", blockId: m.blockId, start: m.start, query: "", index: 0 });
            focus(m.blockId, m.start);
            return;
          }
          const b = { ...blocks[index]!, text };
          const list = blocks.map((x, i) => (i === index ? b : x));
          if (type === "divider" && text.trim()) {
            const divider: EditorBlock = { ...blank("divider", indentOf(b)) };
            const after = blank("paragraph", indentOf(b));
            const next = [...list];
            next.splice(index + 1, 0, divider, after);
            emit(next);
            focus(after.id, "start");
            return;
          }
          const next: EditorBlock = {
            id: b.id,
            type,
            text: type === "divider" ? "" : text,
            ...(b.indent ? { indent: b.indent } : {}),
            ...(type === "callout" ? { icon: "💡" } : {}),
          };
          const out = list.map((x, i) => (i === index ? next : x));
          if (type === "divider") {
            const after = blank("paragraph", indentOf(b));
            out.splice(index + 1, 0, after);
            emit(out);
            focus(after.id, "start");
          } else {
            emit(out);
            focus(b.id, m.start);
          }
        },
      }));
      return types.filter((c) => !m.query || matchesSearch(m.query, c.label, c.hint ?? "", c.key));
    }
    const found = pages.filter((p) => !m.query || matchesSearch(m.query, p.title)).slice(0, 8);
    const link = (id: number) => {
      if (m.kind === "pick") {
        const b = blocks[index]!;
        const pageBlock: EditorBlock = { id: newEditorBlockId(), type: "page", text: "", pageId: id, ...(b.indent ? { indent: b.indent } : {}) };
        if (!b.text.trim()) {
          emit(blocks.map((x, i) => (i === index ? { ...pageBlock, id: b.id } : x)));
          focus(b.id);
        } else insertAfter(index, pageBlock);
        return;
      }
      const b = blocks[index]!;
      const token = `[[page:${id}]]`;
      const text = b.text.slice(0, m.start) + token + b.text.slice(m.start + 2 + m.query.length);
      emit(blocks.map((x, i) => (i === index ? { ...x, text } : x)));
      focus(b.id, m.start + token.length);
    };
    const commands: Command[] = found.map((p) => ({ key: `page-${p.id}`, label: `${p.icon || "📄"} ${p.title || labels.untitled}`, run: () => link(p.id) }));
    if (onCreatePage)
      commands.push({
        key: "new",
        label: `＋ ${labels.newPage(m.query.trim())}`,
        run: () => {
          void Promise.resolve(onCreatePage(m.query.trim())).then((id) => id !== undefined && link(id));
        },
      });
    return commands;
  };
  const commands = menu ? commandsFor(menu) : [];
  const choose = (i: number) => {
    const c = commands[i];
    setMenu(null);
    c?.run();
  };

  /** After typing: markdown shortcuts, and the / and [[ menus. */
  const typed = (index: number, text: string, caret: number) => {
    const b = blocks[index]!;
    if (b.type === "paragraph" && caret === text.indexOf(" ") + 1) {
      const head = text.slice(0, caret);
      const rest = text.slice(caret);
      const shortcut: [RegExp, EditorBlockType, Partial<EditorBlock>?][] = [
        [/^# $/, "heading1"],
        [/^## $/, "heading2"],
        [/^### $/, "heading3"],
        [/^[-*•] $/, "bullet"],
        [/^1[.)] $/, "numbered"],
        [/^\[ ?\] $/, "todo", { checked: false }],
        [/^\[x\] $/i, "todo", { checked: true }],
        [/^> $/, "quote"],
        [/^``` $/, "code"],
        [/^!> $/, "callout"],
        [/^>> $/, "toggle"],
      ];
      for (const [pattern, type, extra] of shortcut)
        if (pattern.test(head)) {
          const next: EditorBlock = {
            id: b.id,
            type,
            text: rest,
            ...(b.indent ? { indent: b.indent } : {}),
            ...(type === "callout" ? { icon: "💡" } : {}),
            ...extra,
          };
          emit(blocks.map((x, i) => (i === index ? next : x)));
          focus(b.id, 0);
          return;
        }
    }
    if (b.type !== "code" && text === "---") {
      setType(index, "divider");
      return;
    }
    emit(blocks.map((x, i) => (i === index ? { ...x, text } : x)));
    // Menus: "/" at the start or after a space; "[[" anywhere.
    const before = text.slice(0, caret);
    const slash = before.match(/(^|\s)\/([^\s/]*)$/);
    const mention = before.match(/\[\[([^\]\n]*)$/);
    if (b.type !== "code" && mention) setMenu({ kind: "mention", blockId: b.id, start: caret - mention[1]!.length - 2, query: mention[1]!, index: 0 });
    else if (b.type !== "code" && slash) setMenu({ kind: "slash", blockId: b.id, start: caret - slash[2]!.length - 1, query: slash[2]!, index: 0 });
    else if (menu?.blockId === b.id && menu.kind !== "pick") setMenu(null);
  };

  const wrap = (el: HTMLTextAreaElement, index: number, mark: string, close = mark) => {
    const { selectionStart: s, selectionEnd: e, value: v } = el;
    const text = v.slice(0, s) + mark + v.slice(s, e) + close + v.slice(e);
    emit(blocks.map((x, i) => (i === index ? { ...x, text } : x)));
    focusRequest.current = { id: blocks[index]!.id, at: e === s ? s + mark.length : e + mark.length + close.length };
  };

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>, index: number) => {
    const el = event.currentTarget;
    const b = blocks[index]!;
    const { selectionStart: caret, selectionEnd, value: text } = el;
    const mod = event.metaKey || event.ctrlKey;
    if (menu && menu.blockId === b.id) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const n = Math.max(1, commands.length);
        setMenu({ ...menu, index: (menu.index + (event.key === "ArrowDown" ? 1 : n - 1)) % n });
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && commands.length) {
        event.preventDefault();
        choose(menu.index);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMenu(null);
        return;
      }
    }
    if (mod && !event.shiftKey && ["b", "i", "e"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      wrap(el, index, { b: "**", i: "*", e: "`" }[event.key.toLowerCase()]!);
      return;
    }
    if (mod && event.shiftKey && event.key.toLowerCase() === "x") {
      event.preventDefault();
      wrap(el, index, "~~");
      return;
    }
    if (mod && event.key.toLowerCase() === "k") {
      // [selection](|): the caret waits for the address (or in [|] without a selection).
      event.preventDefault();
      const label = text.slice(caret, selectionEnd);
      emit(blocks.map((x, i) => (i === index ? { ...x, text: `${text.slice(0, caret)}[${label}]()${text.slice(selectionEnd)}` } : x)));
      focusRequest.current = { id: b.id, at: label ? caret + label.length + 3 : caret + 1 };
      return;
    }
    if (mod && event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      shift(index, event.key === "ArrowUp" ? -1 : 1);
      return;
    }
    if (mod && event.key.toLowerCase() === "d") {
      event.preventDefault();
      insertAfter(subtreeEnd(blocks, index) - 1, { ...b, id: newEditorBlockId() }, "end");
      return;
    }
    if (event.key === "Tab") {
      if (b.type === "code" && !event.shiftKey) {
        event.preventDefault();
        const next = `${text.slice(0, caret)}  ${text.slice(selectionEnd)}`;
        emit(blocks.map((x, i) => (i === index ? { ...x, text: next } : x)));
        focusRequest.current = { id: b.id, at: caret + 2 };
        return;
      }
      event.preventDefault();
      reindent(index, event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && (b.type !== "code" || mod)) {
      event.preventDefault();
      if (!text && b.type !== "paragraph") {
        // An empty list item ends the list (or steps out one level).
        if (indentOf(b) > 0 && b.type !== "toggle") reindent(index, -1);
        else update(b.id, { type: "paragraph", checked: undefined, icon: undefined, collapsed: undefined });
        focusRequest.current = { id: b.id, at: 0 };
        return;
      }
      if (caret === 0 && text) {
        const before = blank(CONTINUES.has(b.type) ? b.type : "paragraph", indentOf(b));
        const next = [...blocks];
        next.splice(index, 0, before);
        emit(next);
        focus(b.id, 0);
        return;
      }
      const head = text.slice(0, caret);
      const tail = text.slice(selectionEnd);
      const openToggle = b.type === "toggle" && !b.collapsed;
      const child = { ...blank(CONTINUES.has(b.type) ? b.type : "paragraph", indentOf(b) + (openToggle ? 1 : 0)), text: tail };
      const next = blocks.map((x, i) => (i === index ? { ...x, text: head } : x));
      next.splice(b.type === "toggle" && b.collapsed ? subtreeEnd(blocks, index) : index + 1, 0, child);
      emit(next);
      focus(child.id, 0);
      return;
    }
    if (event.key === "Backspace" && caret === 0 && selectionEnd === 0) {
      if (b.type !== "paragraph") {
        event.preventDefault();
        update(b.id, { type: "paragraph", checked: undefined, icon: undefined, collapsed: undefined });
        focusRequest.current = { id: b.id, at: 0 };
        return;
      }
      if (indentOf(b) > 0) {
        event.preventDefault();
        reindent(index, -1);
        return;
      }
      const visible = visibleIndexes(blocks);
      const prevIndex = visible[visible.indexOf(index) - 1];
      if (prevIndex === undefined) return;
      event.preventDefault();
      const prev = blocks[prevIndex]!;
      if (prev.type === "divider" || prev.type === "page") {
        removeAt(prevIndex);
        focus(b.id, 0);
        return;
      }
      emit(blocks.filter((_, i) => i !== index).map((x) => (x.id === prev.id ? { ...x, text: x.text + text } : x)));
      focus(prev.id, prev.text.length);
      return;
    }
    if (event.key === "Delete" && caret === text.length && selectionEnd === caret) {
      const next = blocks[index + 1];
      if (!next) return;
      event.preventDefault();
      if (next.type === "divider" || next.type === "page") removeAt(index + 1);
      else emit(blocks.filter((_, i) => i !== index + 1).map((x) => (x.id === b.id ? { ...x, text: x.text + next.text } : x)));
      focusRequest.current = { id: b.id, at: caret };
      return;
    }
    const visible = visibleIndexes(blocks);
    const position = visible.indexOf(index);
    const go = (to: number | undefined, at: number | "start" | "end") => {
      if (to === undefined) return;
      event.preventDefault();
      setMenu(null);
      focus(blocks[to]!.id, at);
    };
    if (event.key === "ArrowUp" && !text.slice(0, caret).includes("\n"))
      go(visible[position - 1], Math.min(caret, blocks[visible[position - 1] ?? index]!.text.length));
    else if (event.key === "ArrowDown" && !text.slice(selectionEnd).includes("\n"))
      go(visible[position + 1], Math.min(caret, blocks[visible[position + 1] ?? index]!.text.length));
    else if (event.key === "ArrowLeft" && caret === 0 && selectionEnd === 0) go(visible[position - 1], "end");
    else if (event.key === "ArrowRight" && caret === text.length) go(visible[position + 1], "start");
    else if (event.key === "Escape") {
      setMenu(null);
      el.blur();
    }
  };

  /** Keys on blocks without text (dividers, page links). */
  const onKeyOther = (event: KeyboardEvent<HTMLElement>, index: number) => {
    const visible = visibleIndexes(blocks);
    const position = visible.indexOf(index);
    const b = blocks[index]!;
    if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      const to = visible[position - 1] ?? visible[position + 1];
      removeAt(index);
      if (to !== undefined) focus(blocks[to]!.id, "end");
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (b.type === "page" && b.pageId !== undefined && !event.shiftKey) onOpenPage?.(b.pageId);
      else insertAfter(index, blank("paragraph", indentOf(b)));
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      const to = visible[position - 1];
      if (to !== undefined) (event.preventDefault(), focus(blocks[to]!.id, "end"));
    } else if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      const to = visible[position + 1];
      if (to !== undefined) (event.preventDefault(), focus(blocks[to]!.id, "start"));
    } else if ((event.metaKey || event.ctrlKey) && event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      shift(index, event.key === "ArrowUp" ? -1 : 1);
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>, index: number) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text.includes("\n") || blocks[index]!.type === "code") return;
    event.preventDefault();
    const parsed = (
      parseText?.(text) ??
      text
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .map((line) => ({ ...blank(), text: line }))
    ).map((b) => ({
      ...b,
      id: newEditorBlockId(),
      indent: Math.min(6, (b.indent ?? 0) + indentOf(blocks[index]!)),
    }));
    if (!parsed.length) return;
    const b = blocks[index]!;
    const el = event.currentTarget;
    const head = b.text.slice(0, el.selectionStart);
    const tail = b.text.slice(el.selectionEnd);
    const firstPasted = parsed[0]!;
    const merged = b.text.trim()
      ? [{ ...b, text: head + (firstPasted.type === "paragraph" ? firstPasted.text : "") }, ...(firstPasted.type === "paragraph" ? parsed.slice(1) : parsed)]
      : [{ ...firstPasted, id: b.id }, ...parsed.slice(1)];
    const lastBlock = merged.at(-1)!;
    merged[merged.length - 1] = { ...lastBlock, text: lastBlock.text + tail };
    const next = [...blocks];
    next.splice(index, 1, ...merged);
    emit(next);
    focus(merged.at(-1)!.id, lastBlock.text.length);
  };

  // --- drawing -----------------------------------------------------------------------
  const visible = visibleIndexes(blocks, isCollapsed);
  const textClass = (b: EditorBlock) =>
    cn(
      "block w-full whitespace-pre-wrap break-words",
      b.type === "heading1" && "text-3xl font-bold leading-tight",
      b.type === "heading2" && "text-2xl font-semibold leading-snug",
      b.type === "heading3" && "text-xl font-semibold",
      b.type === "quote" && "italic",
      b.type === "code" && "font-mono text-sm",
      b.type === "todo" && b.checked && "text-muted-foreground line-through",
    );
  const shell = (b: EditorBlock) =>
    cn(
      "min-w-0 flex-1",
      b.type === "quote" && "border-l-4 border-border pl-3",
      b.type === "callout" && "flex gap-2 rounded-lg bg-muted px-3 py-2",
      b.type === "code" && "rounded-lg bg-muted px-3 py-2",
    );
  const placeholderOf = (b: EditorBlock, isActive: boolean) =>
    b.type === "paragraph" ? (isActive || blocks.length === 1 ? labels.placeholder : "") : labels.types[b.type];

  const field = (b: EditorBlock, index: number) => {
    const isActive = active === b.id && !readOnly;
    if (isActive)
      return (
        <textarea
          ref={(el) => {
            if (el) {
              fields.current.set(b.id, el);
              el.style.height = "0px";
              el.style.height = `${el.scrollHeight}px`;
            } else fields.current.delete(b.id);
          }}
          aria-label={labels.types[b.type]}
          rows={1}
          spellCheck={b.type !== "code"}
          value={b.text}
          placeholder={placeholderOf(b, true)}
          className={cn(textClass(b), "resize-none overflow-hidden bg-transparent p-0 outline-none placeholder:text-muted-foreground/60")}
          onChange={(e) => typed(index, e.target.value, e.target.selectionStart)}
          onKeyDown={(e) => onKey(e, index)}
          onPaste={(e) => onPaste(e, index)}
          onSelect={(e) => {
            if (menu?.blockId === b.id && e.currentTarget.selectionStart < menu.start) setMenu(null);
          }}
          onBlur={() => {
            setActive((a) => (a === b.id ? null : a));
            setMenu((m) => (m?.blockId === b.id ? null : m));
          }}
        />
      );
    return (
      <div
        role={readOnly ? undefined : "textbox"}
        aria-label={readOnly ? undefined : labels.types[b.type]}
        tabIndex={readOnly ? undefined : 0}
        data-placeholder={placeholderOf(b, false) || undefined}
        className={cn(
          textClass(b),
          !readOnly && "cursor-text",
          !b.text && "min-h-[1.5em] text-muted-foreground/60 empty:before:content-[attr(data-placeholder)]",
        )}
        onMouseDown={(e) => {
          // Before the browser focuses it: the caret goes where the click was.
          if (readOnly || e.button !== 0) return;
          e.preventDefault();
          focus(b.id, b.type === "code" ? b.text.length : caretFromClick(e, b.text.length));
        }}
        onFocus={() => !readOnly && active !== b.id && focus(b.id, "end")}
      >
        {b.text ? b.type === "code" ? <span data-from={0}>{b.text}</span> : renderInline(b.text, context) : null}
      </div>
    );
  };

  const marker = (b: EditorBlock, index: number): ReactNode => {
    switch (b.type) {
      case "bullet":
        return (
          <span className="flex h-[1.5em] w-5 shrink-0 select-none items-center justify-center text-lg leading-none">{["•", "◦", "▪"][indentOf(b) % 3]}</span>
        );
      case "numbered":
        return <span className="h-[1.5em] min-w-5 shrink-0 select-none text-right tabular-nums">{numbers[index]}.</span>;
      case "todo":
        return (
          <span className="flex h-[1.5em] w-5 shrink-0 items-center">
            <Checkbox
              aria-label={b.text || labels.types.todo}
              checked={!!b.checked}
              disabled={readOnly}
              onCheckedChange={(v) => update(b.id, { checked: v === true })}
            />
          </span>
        );
      case "toggle":
        return (
          <button
            type="button"
            aria-label={isCollapsed(b) ? labels.expand : labels.collapse}
            aria-expanded={!isCollapsed(b)}
            className="flex h-[1.5em] w-5 shrink-0 items-center justify-center rounded bg-transparent p-0 text-muted-foreground hover:bg-accent"
            onClick={() => (readOnly ? setFolds((f) => ({ ...f, [b.id]: !isCollapsed(b) })) : update(b.id, { collapsed: !b.collapsed }))}
          >
            <ChevronRight className={cn("h-4 w-4 transition-transform", !isCollapsed(b) && "rotate-90")} />
          </button>
        );
      default:
        return null;
    }
  };

  const row = (b: EditorBlock, index: number) => {
    const isDrop = drop?.id === b.id;
    const body =
      b.type === "divider" ? (
        <div
          ref={keep(b.id)}
          tabIndex={readOnly ? undefined : 0}
          role="separator"
          className="flex h-6 flex-1 items-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onKeyDown={(e) => onKeyOther(e, index)}
          onFocus={() => setActive(b.id)}
        >
          <hr className="w-full border-border" />
        </div>
      ) : b.type === "page" ? (
        (() => {
          const target = b.pageId === undefined ? undefined : pageMap.get(b.pageId);
          const href = b.pageId === undefined ? undefined : pageHref?.(b.pageId);
          return (
            <a
              ref={keep(b.id)}
              href={href ?? "#"}
              data-page-block={b.pageId}
              className={cn(
                "flex flex-1 items-center gap-2 rounded px-1 py-0.5 font-medium underline decoration-border underline-offset-4 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                !target && "text-muted-foreground line-through",
              )}
              onKeyDown={(e) => onKeyOther(e, index)}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                if (b.pageId !== undefined) onOpenPage?.(b.pageId);
              }}
            >
              {target?.icon ? <span aria-hidden>{target.icon}</span> : <FileText className="h-4 w-4 text-muted-foreground" />}
              {target ? target.title || labels.untitled : labels.missingPage}
            </a>
          );
        })()
      ) : (
        <div className={shell(b)}>
          {b.type === "callout" && (
            <button
              type="button"
              aria-label={labels.changeIcon}
              className="h-[1.5em] shrink-0 bg-transparent p-0 leading-none"
              disabled={readOnly}
              onClick={() => update(b.id, { icon: CALLOUT_ICONS[(CALLOUT_ICONS.indexOf(b.icon ?? "💡") + 1) % CALLOUT_ICONS.length] })}
            >
              {b.icon ?? "💡"}
            </button>
          )}
          <div className="relative min-w-0 flex-1">
            {field(b, index)}
            {menu?.blockId === b.id && active === b.id && (
              <ul
                role="listbox"
                aria-label={menu.kind === "slash" ? labels.turnInto : labels.linkToPage}
                className="absolute left-0 top-full z-20 mt-1 max-h-72 w-72 overflow-y-auto rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
              >
                {commands.length === 0 ? (
                  <li className="px-2 py-1.5 text-muted-foreground">{labels.noMatches}</li>
                ) : (
                  commands.map((c, i) => (
                    <li
                      key={c.key}
                      role="option"
                      aria-selected={i === menu.index}
                      className={cn("cursor-pointer rounded-sm px-2 py-1.5", i === menu.index && "bg-accent text-accent-foreground")}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setMenu({ ...menu, index: i })}
                      onClick={() => choose(i)}
                    >
                      {c.label}
                    </li>
                  ))
                )}
              </ul>
            )}
          </div>
        </div>
      );
    return (
      <div
        key={b.id}
        data-block={b.id}
        data-type={b.type}
        className={cn(
          "group/block relative flex items-start gap-1 rounded py-0.5",
          marks?.[b.id] && "bg-primary/5 ring-1 ring-primary/30",
          b.type === "heading1" && "mt-6",
          b.type === "heading2" && "mt-4",
          b.type === "heading3" && "mt-3",
          isDrop && (drop.after ? "shadow-[0_2px_0_var(--primary)]" : "shadow-[0_-2px_0_var(--primary)]"),
        )}
        style={{ paddingLeft: `${indentOf(b) * 1.5}rem` }}
        onDragOver={(e: DragEvent) => {
          if (readOnly || !e.dataTransfer.types.includes("text/x-block")) return;
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          setDrop({ id: b.id, after: e.clientY > box.top + box.height / 2 });
        }}
        onDragLeave={() => setDrop((d) => (d?.id === b.id ? null : d))}
        onDrop={(e: DragEvent) => {
          e.preventDefault();
          const id = e.dataTransfer.getData("text/x-block");
          if (id && id !== b.id) moveTo(id, b.id, drop?.after ?? false);
          setDrop(null);
        }}
      >
        {!readOnly && (
          <div className="absolute -left-12 top-0.5 flex opacity-0 transition-opacity focus-within:opacity-100 group-hover/block:opacity-100">
            <button
              type="button"
              aria-label={labels.addBelow}
              className="flex h-6 w-6 items-center justify-center rounded bg-transparent p-0 text-muted-foreground hover:bg-accent"
              onClick={() => insertAfter(subtreeEnd(blocks, index) - 1, blank("paragraph", indentOf(b)))}
            >
              <Plus className="h-4 w-4" />
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  draggable
                  aria-label={labels.handle}
                  title={labels.handle}
                  className="flex h-6 w-5 cursor-grab items-center justify-center rounded bg-transparent p-0 text-muted-foreground hover:bg-accent"
                  onDragStart={(e) => {
                    e.dataTransfer.setData("text/x-block", b.id);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => setDrop(null)}
                >
                  <GripVertical className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {b.type !== "divider" && b.type !== "page" && (
                  <>
                    <DropdownMenuLabel>{labels.turnInto}</DropdownMenuLabel>
                    {TEXT_TYPES.filter((t) => t !== b.type).map((t) => (
                      <DropdownMenuItem key={t} onSelect={() => setType(index, t)}>
                        {labels.types[t]}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem onSelect={() => insertAfter(subtreeEnd(blocks, index) - 1, { ...b, id: newEditorBlockId() }, "end")}>
                  {labels.duplicate}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => shift(index, -1)}>{labels.moveUp}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => shift(index, 1)}>{labels.moveDown}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem destructive onSelect={() => removeAt(index)}>
                  {labels.remove}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
        {marker(b, index)}
        {body}
        {marks?.[b.id] && (
          <span className="shrink-0 self-center text-xs text-muted-foreground" data-mark={b.id}>
            {marks[b.id]}
          </span>
        )}
      </div>
    );
  };

  return (
    <div role="group" aria-label={labels.editor} className={cn("flex flex-col pl-12 text-base leading-[1.5]", className)}>
      {visible.map((i) => (
        <Fragment key={blocks[i]!.id}>{row(blocks[i]!, i)}</Fragment>
      ))}
      {!readOnly && (
        <div
          aria-hidden
          className="min-h-16 flex-1 cursor-text"
          onClick={() => {
            const last = blocks.at(-1)!;
            if (last.type === "paragraph" && !last.text) focus(last.id, "end");
            else insertAfter(blocks.length - 1, blank());
          }}
        />
      )}
    </div>
  );
}
