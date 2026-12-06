// Unmatched-report builder for curated availability.
//
// Emits `unmatched-report.json`: curated rows that do not match the
// recommendation universe, so "no data" is never confused with "out of stock".
// It uses the same dedupe/join rules as the runtime (`shared/availability/join.js`)
// and matches against:
//
//   - the recommendation dataset (AniList snapshot): titles + aliases, no editorial;
//   - the fixed catalog: titles with a known editorial.
//
// Dev/CI only; the report is a curation artifact and is not packaged.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_AVAILABILITY_VERSION } from '../../shared/availability/validate.js';
import { normalizePublisher, normalizeTitle } from '../../shared/recommendations/normalize.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

export const DEFAULT_DATASET_PATH = path.join(ROOT, 'shared/recommendations/dataset/dataset.json.gz');
export const DEFAULT_CATALOG_PATH = path.join(ROOT, 'shared/recommendations/catalog.json');
export const UNMATCHED_REPORT_FILENAME = 'unmatched-report.json';

const universeCache = new Map();

export function resetUniverseCache() {
  universeCache.clear();
}

function displayPath(file) {
  const resolved = path.resolve(file);
  const relative = path.relative(ROOT, resolved);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    return relative.split(path.sep).join('/');
  }
  return path.basename(resolved);
}

function readDatasetPayload(datasetPath) {
  const bytes = fs.readFileSync(datasetPath);
  // The shipped dataset is gzip; plain JSON is accepted too so the tool and its
  // tests can point at a small fixture without building a gzip first.
  const isGzip = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  const text = (isGzip ? zlib.gunzipSync(bytes) : bytes).toString('utf8');
  return JSON.parse(text);
}

// Builds the title universe from the recommendation dataset (primary AniList
// snapshot) and the publisher map from the fixed catalog. The dataset has no
// editorial, so a title that only appears there cannot confirm the editorial the
// runtime join needs; the report flags it as `publisher-unknown` instead of
// pretending it matched.
export function loadRecommendationUniverse({
  datasetPath = DEFAULT_DATASET_PATH,
  catalogPath = DEFAULT_CATALOG_PATH,
} = {}) {
  const cacheKey = `${path.resolve(datasetPath)}|${path.resolve(catalogPath)}`;
  const cached = universeCache.get(cacheKey);
  if (cached) return cached;

  const dataset = readDatasetPayload(datasetPath);
  if (!Array.isArray(dataset?.items)) {
    throw new Error(`dataset de recomendaciones inválido: falta items en ${datasetPath}`);
  }
  const datasetTitles = new Set();
  for (const item of dataset.items) {
    const titles = [item?.title, ...(Array.isArray(item?.titles) ? item.titles : [])];
    for (const title of titles) {
      const normalized = normalizeTitle(title);
      if (normalized) datasetTitles.add(normalized);
    }
  }

  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  if (!Array.isArray(catalog)) {
    throw new Error(`catálogo de recomendaciones inválido: ${catalogPath}`);
  }
  const catalogByTitle = new Map();
  const knownPublishersByTitle = new Map();
  for (const entry of catalog) {
    const title = normalizeTitle(entry?.title);
    const publisher = normalizePublisher(entry?.publisher);
    if (!title || !publisher) continue;
    if (!catalogByTitle.has(title)) catalogByTitle.set(title, new Set());
    catalogByTitle.get(title).add(publisher);
    if (!knownPublishersByTitle.has(title)) knownPublishersByTitle.set(title, new Set());
    knownPublishersByTitle.get(title).add(entry.publisher);
  }
  for (const [title, publishers] of knownPublishersByTitle) {
    knownPublishersByTitle.set(title, [...publishers].sort());
  }

  const universe = {
    datasetTitles,
    catalogByTitle,
    knownPublishersByTitle,
    datasetCount: dataset.items.length,
    catalogCount: catalog.length,
  };
  universeCache.set(cacheKey, universe);
  return universe;
}

// Same rules as the runtime join: normalized title + editorial. A title present
// only in the AniList dataset (no editorial) is not a valid runtime match.
export function classifyAvailabilityItem(item, universe) {
  const title = normalizeTitle(item?.title);
  const publisher = normalizePublisher(item?.editorial);
  const catalogPublishers = universe.catalogByTitle.get(title);
  if (catalogPublishers) {
    if (catalogPublishers.has(publisher)) return null;
    return {
      reason: 'publisher-mismatch',
      knownPublishers: universe.knownPublishersByTitle.get(title) ?? [],
    };
  }
  if (universe.datasetTitles.has(title)) return { reason: 'publisher-unknown' };
  return { reason: 'no-title' };
}

function reportEntry(item, match) {
  const entry = {
    source: item.source,
    externalId: item.externalId,
    editorial: item.editorial,
    title: item.title,
    normalizedTitle: item.normalizedTitle,
    available: item.available,
    fetchedAt: item.fetchedAt,
    reason: match.reason,
  };
  if (item.price != null) entry.price = item.price;
  if (item.currency) entry.currency = item.currency;
  if (item.url) entry.url = item.url;
  if (item.note) entry.note = item.note;
  if (match.knownPublishers) entry.knownPublishers = match.knownPublishers;
  return entry;
}

function compareReportEntries(left, right) {
  if (left.normalizedTitle !== right.normalizedTitle) {
    return left.normalizedTitle < right.normalizedTitle ? -1 : 1;
  }
  if (left.editorial !== right.editorial) return left.editorial < right.editorial ? -1 : 1;
  if (left.externalId !== right.externalId) return left.externalId < right.externalId ? -1 : 1;
  if (left.reason !== right.reason) return left.reason < right.reason ? -1 : 1;
  return 0;
}

// `items` must already be deduped by join key (see buildAvailabilityIndex), so
// the report mirrors what the runtime would actually try to join.
export function buildUnmatchedReport({
  items,
  universe,
  generatedAt,
  datasetPath = DEFAULT_DATASET_PATH,
  catalogPath = DEFAULT_CATALOG_PATH,
}) {
  const unmatched = [];
  for (const item of items) {
    const match = classifyAvailabilityItem(item, universe);
    if (!match) continue;
    unmatched.push(reportEntry(item, match));
  }
  unmatched.sort(compareReportEntries);
  return {
    version: SUPPORTED_AVAILABILITY_VERSION,
    generatedAt,
    count: unmatched.length,
    universe: {
      dataset: { path: displayPath(datasetPath), count: universe.datasetCount },
      catalog: { path: displayPath(catalogPath), count: universe.catalogCount },
    },
    items: unmatched,
  };
}
