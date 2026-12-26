/**
 * Finding a person in free text, for GDPR erasure: what names them in a title or a note can't be erased by id, so the
 * hooks list it (`ErasureReport.review`) for someone to look at.
 */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The full name and its longer words (4 letters up), so "Bára Nováková" also finds "Nováková". */
export function termsFor(name: string): string[] {
  const words = name.split(/\s+/).filter((w) => w.length >= 4);
  return [...new Set([name.trim(), ...words])].filter(Boolean);
}

/** A short excerpt around the first mention of any term (accents and case ignored), or undefined. */
export function mentions(text: string | null | undefined, terms: readonly string[]): string | undefined {
  if (!text) return undefined;
  // Letter by letter, so positions in the folded text are positions in the original.
  const letters = [...text];
  const folded = letters.map((c) => fold(c) || " ");
  const starts: number[] = [];
  let length = 0;
  for (const f of folded) {
    starts.push(length);
    length += f.length;
  }
  const haystack = folded.join("");
  for (const term of terms) {
    const at = haystack.indexOf(fold(term));
    if (at < 0) continue;
    const letter = starts.findLastIndex((s) => s <= at);
    const from = Math.max(0, letter - 30);
    const to = Math.min(letters.length, letter + [...term].length + 30);
    return `${from > 0 ? "…" : ""}${letters.slice(from, to).join("")}${to < letters.length ? "…" : ""}`;
  }
  return undefined;
}
