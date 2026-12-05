// Editorial availability for recommendations (manual/curated source).
//
// The runtime consumes the immutable artifact generated offline by
// `tools/availability/build_availability.js`:
//
//   shared/availability/dataset.json.gz + manifest.json
//
// The artifact is read lazily (one validated copy per resolved directory),
// checked against the manifest SHA-256/version, indexed by normalized title +
// editorial, and attached to recommendation items as an *informative* field. A
// missing, corrupt or incompatible artifact degrades to `null`: recommendations
// are returned exactly as before, without a badge.
//
// The artifact is immutable and cached per process (including a 30 s negative
// cache for bad files). After regenerating it, restart the app (or use a new
// directory in tests) to pick up the new file.
//
// Nothing here performs network I/O and nothing changes score, order, filters or
// the `limit` fill. Scraping is a future phase gated on written permission.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  DATASET_FILENAME,
  MANIFEST_FILENAME,
  SUPPORTED_AVAILABILITY_VERSION,
  availabilityKey,
  normalizeArtifactDocument,
} from '../../../shared/availability/validate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_AVAILABILITY_DIR = path.resolve(__dirname, '../../../shared/availability');
export { DATASET_FILENAME, MANIFEST_FILENAME };

// A short negative cache avoids re-reading + re-validating and re-logging a bad
// artifact on every recommendation call while it stays on disk.
export const NEGATIVE_CACHE_TTL_MS = 30_000;

const indexCache = new Map();
const failedCache = new Map();

export function resetAvailabilityCache() {
  indexCache.clear();
  failedCache.clear();
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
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
  const datasetPath = path.join(dir, DATASET_FILENAME);
  const manifestPath = path.join(dir, MANIFEST_FILENAME);
  if (!fs.existsSync(datasetPath) || !fs.existsSync(manifestPath)) {
    throw new Error(`faltan ${DATASET_FILENAME} o ${MANIFEST_FILENAME}`);
  }

  let manifest;
  try {
    manifest = readJson(manifestPath);
  } catch {
    throw new Error(`${MANIFEST_FILENAME} no es JSON válido`);
  }
  if (manifest == null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`${MANIFEST_FILENAME} no es un objeto`);
  }
  const manifestVersion = manifest.schemaVersion ?? manifest.version;
  if (manifestVersion !== SUPPORTED_AVAILABILITY_VERSION) {
    throw new Error(`versión de manifest no soportada: ${manifestVersion}`);
  }
  if (typeof manifest.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(manifest.sha256)) {
    throw new Error(`${MANIFEST_FILENAME} no tiene un sha256 válido`);
  }

  const datasetBytes = fs.readFileSync(datasetPath);
  const actualSha = crypto.createHash('sha256').update(datasetBytes).digest('hex');
  if (manifest.sha256.toLowerCase() !== actualSha) {
    throw new Error('checksum no coincide');
  }
  if (Number.isInteger(manifest.bytes) && manifest.bytes !== datasetBytes.length) {
    throw new Error('manifest bytes no coincide con el dataset');
  }

  let raw;
  try {
    raw = JSON.parse(zlib.gunzipSync(datasetBytes).toString('utf8'));
  } catch {
    throw new Error('el dataset no descomprime a JSON');
  }

  let doc;
  try {
    doc = normalizeArtifactDocument(raw);
  } catch (err) {
    throw new Error(err?.message ?? err);
  }
  if (Number.isInteger(manifest.count) && manifest.count !== doc.items.length) {
    throw new Error('manifest count no coincide con items');
  }

  const items = dedupeByExternalId(doc.items);
  const byKey = new Map();
  for (const item of items) {
    const key = availabilityKey(item.title, item.editorial);
    if (!key) continue;
    const current = byKey.get(key);
    if (!current || isNewerOrEqual(item, current)) byKey.set(key, item);
  }

  return {
    dir,
    version: doc.version,
    generatedAt: doc.generatedAt,
    sources: doc.sources,
    items,
    byKey,
  };
}

// Lazy, cached load. Returns `null` (never throws) when the artifact is absent,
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
