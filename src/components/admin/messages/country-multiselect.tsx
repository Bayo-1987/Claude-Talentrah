"use client";

import { useState } from "react";
import { MESSAGE_COUNTRIES, MESSAGE_COUNTRY_ENTRIES, NO_COUNTRY_SET, OTHER_COUNTRY } from "@/lib/admin/messages/countries";
import { SELECT_ALL_NOTE, clearAll, filterEntries, selectAll, selectionSummary, toggleEntry } from "./country-select-core";

const box = "min-h-11 border-[1.5px] border-ink bg-card px-3.5 py-2.5 font-body text-[15px] text-ink";
const small = "min-h-11 min-w-11 border-[1.5px] border-ink bg-card px-3 py-2 font-body text-[14px] font-semibold text-ink hover:border-rust hover:text-rust";

/**
 * "People in the countries you choose". A searchable list of native checkboxes (no library: light on a low-end phone). Every ticked entry posts as `segmentCountries`; an entry the search hides
 * stays in the form and still posts, because it is hidden, not removed. The extras sit last, under a divider.
 */
export function CountryMultiSelect() {
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const shown = new Set(filterEntries(MESSAGE_COUNTRY_ENTRIES, query));
  const total = MESSAGE_COUNTRY_ENTRIES.length;

  function row(entry: string) {
    return (
      <li key={entry} hidden={!shown.has(entry)}>
        <label className="flex min-h-11 items-center gap-3 text-[14.5px]">
          <input type="checkbox" name="segmentCountries" value={entry} checked={selected.includes(entry)} onChange={() => setSelected((s) => toggleEntry(MESSAGE_COUNTRY_ENTRIES, s, entry))} className="h-5 w-5" />
          {entry}
        </label>
      </li>
    );
  }

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-[13px] font-semibold text-ink-soft">People in the countries you choose (only for that audience)</legend>
      <input type="search" aria-label="Search countries" placeholder="Search countries" value={query} onChange={(e) => setQuery(e.target.value)} className={box} />
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={small} onClick={() => setSelected(selectAll(MESSAGE_COUNTRY_ENTRIES))}>Select all</button>
        <button type="button" className={small} onClick={() => setSelected(clearAll())}>Clear</button>
        <span role="status" aria-live="polite" className="text-[13.5px] text-ink-soft">{selectionSummary(selected, total)}</span>
      </div>
      <p className="text-[13px] text-ink-soft">{SELECT_ALL_NOTE}</p>
      {selected.length > 0 && selected.length < total && (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {selected.map((entry) => (
            <li key={entry}>
              <button type="button" className="min-h-11 border-[1.5px] border-ink bg-card px-3 text-[13.5px]" aria-label={`Remove ${entry}`} onClick={() => setSelected((s) => toggleEntry(MESSAGE_COUNTRY_ENTRIES, s, entry))}>
                {entry} ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <ul className="m-0 flex max-h-72 list-none flex-col overflow-y-auto border-[1.5px] border-ink bg-card p-2">
        {MESSAGE_COUNTRIES.map(row)}
        <li aria-hidden="true" className="my-2 border-t border-line" hidden={!shown.has(NO_COUNTRY_SET) && !shown.has(OTHER_COUNTRY)} />
        {row(NO_COUNTRY_SET)}
        {row(OTHER_COUNTRY)}
      </ul>
    </fieldset>
  );
}
