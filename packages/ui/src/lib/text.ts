/** For searching: lower case, accents dropped, so "sarka" finds "Šárka". */
export const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** Whether every word of `query` is in one of `texts`, ignoring case and accents. An empty query matches. */
export function matchesSearch(query: string, ...texts: readonly (string | null | undefined)[]): boolean {
  const haystack = fold(texts.filter(Boolean).join(" "));
  return fold(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}
