// Shared join helpers for availability.
//
// Used by both the runtime loader and the offline builder so the "match" in
// `unmatched-report.json` uses exactly the same rules as the badge in the app:
// `externalId` dedupes/refreshes rows, and the join key is normalized title +
// editorial. Newest `fetchedAt` wins on repeated externalId or key.

import { availabilityKey } from './validate.js';

export function fetchedAtMs(item) {
  const value = Date.parse(item.fetchedAt);
  return Number.isNaN(value) ? 0 : value;
}

export function isNewerOrEqual(candidate, current) {
  return fetchedAtMs(candidate) >= fetchedAtMs(current);
}

export function dedupeByExternalId(items) {
  const byExternal = new Map();
  const withoutExternal = [];
  for (const item of items) {
    if (!item.externalId) {
      withoutExternal.push(item);
      continue;
    }
    const current = byExternal.get(item.externalId);
    if (!current || isNewerOrEqual(item, current)) byExternal.set(item.externalId, item);
  }
  return [...byExternal.values(), ...withoutExternal];
}

// Returns the items deduped by externalId, the unique items by join key (newest
// wins) and the key -> item index used by the runtime lookup.
export function buildAvailabilityIndex(items) {
  const dedupedItems = dedupeByExternalId(items);
  const byKey = new Map();
  for (const item of dedupedItems) {
    const key = availabilityKey(item.title, item.editorial);
    if (!key) continue;
    const current = byKey.get(key);
    if (!current || isNewerOrEqual(item, current)) byKey.set(key, item);
  }
  return { items: [...byKey.values()], dedupedItems, byKey };
}

// A recommendation item carries `publisher` when it comes from the fixed catalog;
// AniList/dataset items usually do not, so they stay "no data" instead of being
// guessed by title alone.
export function lookupAvailability(item, index) {
  if (!index || !item) return null;
  const editorial = item.publisher ?? item.editorial;
  const key = availabilityKey(item.title, editorial);
  if (!key) return null;
  return index.byKey.get(key) ?? null;
}
