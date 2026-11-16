/**
 * The behaviour of the country multi-select, apart from the screen: search, tick, Select all, Clear and the count. Pure, so it is tested without a browser.
 */
export const SELECT_ALL_NOTE = "This selects every country, No country set and Other, which reaches the same people as the Everyone audience.";

/** Lower case, no accents, single spaces: what a search term and an entry are both reduced to. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The entries whose folded name contains the folded search term. An empty term shows all. */
export function filterEntries(entries: readonly string[], query: string): string[] {
  const q = fold(query);
  return q === "" ? [...entries] : entries.filter((e) => fold(e).includes(q));
}

/** Adds the entry when it is not chosen and removes it when it is. The result keeps the list's own order. An entry not in the list changes nothing. */
export function toggleEntry(entries: readonly string[], selected: readonly string[], entry: string): string[] {
  if (!entries.includes(entry)) return [...selected];
  const next = new Set(selected);
  if (next.has(entry)) next.delete(entry);
  else next.add(entry);
  return entries.filter((e) => next.has(e));
}

/** Every entry, both extras included. */
export function selectAll(entries: readonly string[]): string[] {
  return [...entries];
}

export function clearAll(): string[] {
  return [];
}

export function selectionSummary(selected: readonly string[], total: number): string {
  if (selected.length === 0) return "None chosen";
  if (selected.length === total) return `All ${total} selected`;
  return `${selected.length} selected`;
}
