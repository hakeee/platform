/**
 * A page's content: a flat list of blocks, Notion-style. Nesting is `indent`
 * (a toggle hides the blocks indented under it), inline formatting is a small
 * markdown inside `text` (**bold**, *italic*, `code`, ~~struck~~,
 * [label](https://…)) and links to other pages are `[[page:12]]`.
 *
 * Pure functions, shared by the server (plain text for search and the
 * picker) and the web part.
 */
import { z } from "zod";

export const BLOCK_TYPES = [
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
export type BlockType = (typeof BLOCK_TYPES)[number];

export const blockSchema = z.object({
  id: z.string().min(1).max(40),
  type: z.enum(BLOCK_TYPES),
  text: z.string().max(20_000),
  /** 0–6: under the block before with a smaller indent. */
  indent: z.number().int().min(0).max(6).optional(),
  /** To-dos. */
  checked: z.boolean().optional(),
  /** Toggles: the blocks under it are hidden. */
  collapsed: z.boolean().optional(),
  /** Callouts: an emoji. */
  icon: z.string().max(16).optional(),
  /** `page` blocks: the page linked. */
  pageId: z.number().int().optional(),
});
export type Block = z.infer<typeof blockSchema>;
export const blocksSchema = z.array(blockSchema).max(5000);

/** Page links inside text: `[[page:12]]`. */
export const MENTION = /\[\[page:(\d+)\]\]/g;

let counter = 0;
/** A block id unique enough within a page. */
export const newBlockId = () => `${Date.now().toString(36)}${(counter++ % 1296).toString(36).padStart(2, "0")}${Math.random().toString(36).slice(2, 6)}`;

/** The pages a page links to, by mention or page block. */
export function linkedPages(blocks: readonly Block[]): number[] {
  const ids = new Set<number>();
  for (const b of blocks) {
    if (b.type === "page" && b.pageId !== undefined) ids.add(b.pageId);
    for (const m of b.text.matchAll(MENTION)) ids.add(Number(m[1]));
  }
  return [...ids];
}

/** Inline markdown as plain text: formatting marks dropped, links as "label (url)", page links as their titles. */
export function inlineToText(text: string, titleOf: (id: number) => string | undefined = () => undefined): string {
  return text
    .replace(MENTION, (_, id: string) => titleOf(Number(id)) ?? "")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => (label === url ? url : `${label} (${url})`))
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(^|[^\w*])\*(?!\s)(.+?)\*(?!\w)/g, "$1$2");
}

/** Each block's number in its numbered list (0 for other blocks): blocks nested in between don't restart it. */
export function listNumbers(blocks: readonly Pick<Block, "type" | "indent">[]): number[] {
  const counters: number[] = [];
  return blocks.map((b) => {
    const indent = b.indent ?? 0;
    counters.length = indent + 1;
    counters[indent] = b.type === "numbered" ? (counters[indent] ?? 0) + 1 : 0;
    return counters[indent]!;
  });
}

/**
 * Blocks as plain text, for inserting into a note or an email and for search:
 * lists keep their markers, nesting is two spaces, collapsed toggles keep
 * their content.
 */
export function blocksToText(blocks: readonly Block[], titleOf?: (id: number) => string | undefined): string {
  const out: string[] = [];
  const numbers = listNumbers(blocks);
  for (const [i, b] of blocks.entries()) {
    const indent = b.indent ?? 0;
    const pad = "  ".repeat(indent);
    const text = inlineToText(b.text, titleOf);
    const line = (() => {
      switch (b.type) {
        case "bullet":
        case "toggle":
          return `- ${text}`;
        case "numbered":
          return `${numbers[i]}. ${text}`;
        case "todo":
          return `${b.checked ? "☑" : "☐"} ${text}`;
        case "quote":
          return `> ${text}`;
        case "callout":
          return `${b.icon ?? "💡"} ${text}`;
        case "divider":
          return "———";
        case "page":
          return b.pageId === undefined ? text : (titleOf?.(b.pageId) ?? text);
        default:
          return text;
      }
    })();
    const separate = i > 0 && (b.type.startsWith("heading") || b.type === "paragraph" || b.type === "code" || b.type === "divider");
    if (separate) out.push("");
    out.push(...line.split("\n").map((l) => pad + l));
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Text (plain or markdown) as blocks: `#` headings, `-`/`*`/`•` bullets,
 * `1.` numbers, `[ ]`/`[x]` to-dos, `>` quotes, ``` code fences, `---`
 * dividers; two leading spaces per level of nesting. Lines of a paragraph
 * stay together, blank lines start a new one. Old snippets and pasted text
 * become blocks this way.
 */
export function textToBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: Block | null = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (!raw.trim()) {
      paragraph = null;
      continue;
    }
    const indent = Math.min(6, Math.floor(raw.match(/^ */)![0].length / 2));
    const line = raw.trim();
    const add = (b: Omit<Block, "id">) => {
      paragraph = null;
      blocks.push({ id: newBlockId(), ...b, ...(indent ? { indent } : {}) });
    };
    if (line.startsWith("```")) {
      const code: string[] = [];
      while (++i < lines.length && !lines[i]!.trim().startsWith("```")) code.push(lines[i]!);
      add({ type: "code", text: code.join("\n") });
      continue;
    }
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) add({ type: `heading${m[1]!.length}` as BlockType, text: m[2]! });
    else if (/^(-{3,}|\*{3,}|—{2,})$/.test(line)) add({ type: "divider", text: "" });
    else if ((m = line.match(/^(?:[-*•]\s+)?\[( |x|X)\]\s*(.*)$/)) || (m = line.match(/^([☐☑✓])\s*(.*)$/)))
      add({ type: "todo", text: m[2]!, checked: /x|X|☑|✓/.test(m[1]!) });
    else if ((m = line.match(/^[-*•]\s+(.*)$/))) add({ type: "bullet", text: m[1]! });
    else if ((m = line.match(/^\d+[.)]\s+(.*)$/))) add({ type: "numbered", text: m[1]! });
    else if ((m = line.match(/^>\s?(.*)$/))) add({ type: "quote", text: m[1]! });
    else if (paragraph && (paragraph.indent ?? 0) === indent) paragraph.text += `\n${line}`;
    else {
      add({ type: "paragraph", text: line });
      paragraph = blocks.at(-1)!;
    }
  }
  return blocks;
}

// --- editing together -------------------------------------------------------------------

const BLOCK_FIELDS = ["type", "text", "indent", "checked", "collapsed", "icon", "pageId"] as const;
const sameField = (a: Block, b: Block, f: (typeof BLOCK_FIELDS)[number]) => (a[f] ?? null) === (b[f] ?? null);
const sameBlock = (a: Block, b: Block) => BLOCK_FIELDS.every((f) => sameField(a, b, f));

/**
 * Merges two people's edits of one language's blocks, both made from `base`:
 * `mine` (being saved now) and `theirs` (saved meanwhile). A block changed
 * on one side takes that change; changed on both, each field takes the side
 * that changed it, mine where both did (a later save wins, but ticking a
 * to-do doesn't undo someone's typing). A block removed on one side goes
 * unless the other changed it. New blocks of both sides stay. The order is
 * mine, with blocks only theirs has fitted in after the block they follow
 * there.
 */
export function mergeBlocks(base: readonly Block[], mine: readonly Block[], theirs: readonly Block[]): Block[] {
  const byId = (list: readonly Block[]) => new Map(list.map((b) => [b.id, b]));
  const [was, m, t] = [byId(base), byId(mine), byId(theirs)];
  const pick = (id: string): Block | undefined => {
    const b = was.get(id);
    const x = m.get(id);
    const y = t.get(id);
    if (!b) return x ?? y;
    if (!x) return y && !sameBlock(y, b) ? y : undefined;
    if (!y) return sameBlock(x, b) ? undefined : x;
    if (sameBlock(x, b)) return y;
    if (sameBlock(y, b)) return x;
    const merged: Record<string, unknown> = { id };
    for (const f of BLOCK_FIELDS) {
      const v = sameField(x, b, f) ? y[f] : x[f];
      if (v !== undefined) merged[f] = v;
    }
    return merged as Block;
  };
  const out: Block[] = [];
  const placed = new Set<string>();
  for (const x of mine) {
    const b = pick(x.id);
    if (b) (out.push(b), placed.add(x.id));
  }
  theirs.forEach((y, i) => {
    if (placed.has(y.id)) return;
    const b = pick(y.id);
    if (!b) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex((o) => o.id === theirs[j]!.id);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    out.splice(at, 0, b);
    placed.add(y.id);
  });
  return out;
}

/** `mergeBlocks` for every language of a page; a language left with no blocks drops out. */
export function mergeContent(
  base: Readonly<Record<string, readonly Block[]>>,
  mine: Readonly<Record<string, readonly Block[]>>,
  theirs: Readonly<Record<string, readonly Block[]>>,
): Record<string, Block[]> {
  const languages = [...new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(base)])];
  return Object.fromEntries(
    languages.map((l) => [l, mergeBlocks(base[l] ?? [], mine[l] ?? [], theirs[l] ?? [])] as const).filter(([, blocks]) => blocks.length),
  );
}

/** Whether two pages' contents are the same, block for block. */
export function sameContent(a: Readonly<Record<string, readonly Block[]>>, b: Readonly<Record<string, readonly Block[]>>): boolean {
  const languages = new Set([...Object.keys(a), ...Object.keys(b)].filter((l) => (a[l]?.length ?? 0) + (b[l]?.length ?? 0) > 0));
  return [...languages].every((l) => {
    const x = a[l] ?? [];
    const y = b[l] ?? [];
    return x.length === y.length && x.every((block, i) => block.id === y[i]!.id && sameBlock(block, y[i]!));
  });
}
