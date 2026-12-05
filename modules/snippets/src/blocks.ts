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
