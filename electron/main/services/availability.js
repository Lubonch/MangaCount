// Editorial availability for recommendations (manual/curated source).
//
// `shared/availability/manual.json` is an immutable, versioned asset edited
// offline. It is loaded lazily (one validated copy per resolved directory),
// indexed by normalized title + editorial, and attached to recommendation items
// as an *informative* field. A missing, corrupt or incompatible file degrades to
// `null`: recommendations are returned exactly as before, without a badge.
//
// Nothing here performs network I/O and nothing changes score, order, filters or
// the `limit` fill. Scraping is a future phase gated on written permission.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MANUAL_FILENAME,
  availabilityKey,
  normalizeAvailabilityDocument,
} from '../../../shared/availability/validate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_AVAILABILITY_DIR = path.resolve(__dirname, '../../../shared/availability');
export { MANUAL_FILENAME };

// A short negative cache avoids re-reading + re-validating and re-logging a bad
// file on every recommendation call while it stays on disk.
export const NEGATIVE_CACHE_TTL_MS = 30_000;

const indexCache = new Map();
const failedCache = new Map();

export function resetAvailabilityCache() {
  indexCache.clear();
  failedCache.clear();
}

function fetchedAtMs(item) {
  const value = Date.parse(item.fetchedAt);
  return Number.isNaN(value) ? 0 : value;
}

// The most recent assertion wins, both for a repeated externalId (refresh) and,
// later, for two rows that collapse to the same join key.
function isNewerOrEqual(candidate, current) {
  return fetchedAtMs(candidate) >= fetchedAtMs(current);
}

function dedupeByExternalId(items) {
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

function buildIndex(dir) {
  const file = path.join(dir, MANUAL_FILENAME);
  if (!fs.existsSync(file)) throw new Error(`falta ${MANUAL_FILENAME}`);

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${MANUAL_FILENAME} no es JSON válido`);
  }

  const doc = normalizeAvailabilityDocument(raw);
  const items = dedupeByExternalId(doc.items);
  const byKey = new Map();
  for (const item of items) {
    const key = availabilityKey(item.title, item.editorial);
    if (!key) continue;
    const current = byKey.get(key);
    if (!current || isNewerOrEqual(item, current)) byKey.set(key, item);
  }

  return { dir, version: doc.version, updatedAt: doc.updatedAt, items, byKey };
}

// Lazy, cached load. Returns `null` (never throws) when the file is absent,
// corrupt or incompatible, so the caller keeps the recommendation untouched.
export function loadAvailability({ availabilityDir = DEFAULT_AVAILABILITY_DIR, logger } = {}) {
  const dir = path.resolve(availabilityDir);
  const cached = indexCache.get(dir);
  if (cached) return cached;

  const failedAt = failedCache.get(dir);
  if (failedAt != null && Date.now() - failedAt < NEGATIVE_CACHE_TTL_MS) return null;

  try {
    const index = buildIndex(dir);
    indexCache.set(dir, index);
    failedCache.delete(dir);
    return index;
  } catch (err) {
    failedCache.set(dir, Date.now());
    logger?.warn?.(`disponibilidad editorial: ${err?.message ?? err}`);
    return null;
  }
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

// Minimal informative payload: only contract fields, no internal join data.
function toAvailability(entry) {
  const availability = {
    source: entry.source,
    editorial: entry.editorial,
    available: entry.available,
    fetchedAt: entry.fetchedAt,
  };
  if (entry.externalId) availability.externalId = entry.externalId;
  if (entry.price != null) availability.price = entry.price;
  if (entry.currency) availability.currency = entry.currency;
  if (entry.url) availability.url = entry.url;
  if (entry.note) availability.note = entry.note;
  return availability;
}

// Returns a new array only when at least one item matched. Never reorders and
// never mutates the input; items keep their score/reason/order intact.
export function attachAvailability(items, { availabilityDir, logger } = {}) {
  if (!Array.isArray(items) || items.length === 0) return items;
  const index = loadAvailability({ availabilityDir, logger });
  if (!index) return items;

  let changed = false;
  const enriched = items.map((item) => {
    const entry = lookupAvailability(item, index);
    if (!entry) return item;
    changed = true;
    return { ...item, availability: toAvailability(entry) };
  });
  return changed ? enriched : items;
}
