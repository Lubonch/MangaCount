// Local recommendation engine backed by the versioned AniList dataset.
//
// The dataset (`shared/recommendations/dataset/dataset.json.gz` + `manifest.json`)
// is an immutable asset: a popularity-ordered snapshot of works with sparse,
// L2-normalised tag vectors and precomputed IDF. It is loaded lazily, validated
// against the manifest checksum and kept as a single in-memory copy per process.
//
// Everything runs in pure JavaScript (no Python, no GPU, no network): the profile
// vector is a weighted sum of the owned works' sparse vectors (resolved through
// `MangaExternalRef`, or by normalised title) with a token fallback from the local
// taste profile, and candidates are ranked by cosine similarity plus a bounded
// popularity bonus.
//
// A missing, corrupt or incompatible dataset degrades to `null` so the caller can
// fall back to live AniList and then the fixed catalog without breaking the app.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { buildUserTasteProfile } from '../../../shared/recommendations/recommendationEngine.js';
import { normalizeTitle, tokenizeText } from '../../../shared/recommendations/normalize.js';
import { getRef } from '../db/repositories/manga-external-refs.js';
import { listEntries } from '../db/repositories/entries.js';
import {
  buildRecommendationFilterContext,
  clampAnilistLimit,
  markRecommendationsSeen,
  selectRecommendationItems,
} from './anilist-recommendations.js';
import { PROVIDER } from './covers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DATASET_DIR = path.resolve(__dirname, '../../../shared/recommendations/dataset');

export const SUPPORTED_DATASET_VERSION = 1;
export const DATASET_FILENAME = 'dataset.json.gz';
export const MANIFEST_FILENAME = 'manifest.json';
// Bounded so popularity only breaks ties between similarly-similar works.
const POPULARITY_WEIGHT = 0.15;
const REASON_TERMS = 3;

// dir -> prepared dataset (or the caller decides to fall back). A single copy is
// kept per resolved directory so tests can point at fixtures without clobbering
// the production asset.
const datasetCache = new Map();
// dir -> timestamp of the last failed load. A short negative cache avoids
// re-reading 1 MB + hashing + gunzip and re-logging a warning on every
// `recommendation:get` while a corrupt dataset stays on disk.
const failedCache = new Map();
export const NEGATIVE_CACHE_TTL_MS = 30_000;

export function resetLocalDatasetCache() {
  datasetCache.clear();
  failedCache.clear();
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function datasetError(message) {
  return new Error(`dataset inválido: ${message}`);
}

// Verifies the manifest against the gzip bytes and the payload schema. Throws on
// any incompatibility; `loadLocalDataset` turns that into `null`.
function prepareDataset(dir) {
  const datasetPath = path.join(dir, DATASET_FILENAME);
  const manifestPath = path.join(dir, MANIFEST_FILENAME);
  if (!fs.existsSync(datasetPath) || !fs.existsSync(manifestPath)) {
    throw datasetError('faltan dataset.json.gz o manifest.json');
  }

  const manifest = readJson(manifestPath);
  if (!manifest || typeof manifest !== 'object') throw datasetError('manifest no es un objeto');
  if (manifest.version !== SUPPORTED_DATASET_VERSION) {
    throw datasetError(`versión de manifest no soportada: ${manifest.version}`);
  }

  const gzipBytes = fs.readFileSync(datasetPath);
  const actualSha = crypto.createHash('sha256').update(gzipBytes).digest('hex');
  if (manifest.sha256 !== actualSha) throw datasetError('checksum no coincide');

  let raw;
  try {
    raw = JSON.parse(zlib.gunzipSync(gzipBytes).toString('utf8'));
  } catch {
    throw datasetError('el gzip no descomprime a JSON');
  }
  if (!raw || typeof raw !== 'object') throw datasetError('payload no es un objeto');
  if (raw.version !== SUPPORTED_DATASET_VERSION) {
    throw datasetError(`versión de dataset no soportada: ${raw.version}`);
  }

  const vocabulary = raw.vocabulary;
  const idf = raw.idf;
  const items = raw.items;
  if (!Array.isArray(vocabulary) || !Array.isArray(idf) || vocabulary.length !== idf.length) {
    throw datasetError('vocabulary e idf deben ser listas de igual longitud');
  }
  if (!Array.isArray(items)) throw datasetError('items debe ser una lista');
  if (Number.isInteger(manifest.count) && manifest.count !== items.length) {
    throw datasetError('manifest count no coincide con items');
  }
  if (Number.isInteger(manifest.vocabSize) && manifest.vocabSize !== vocabulary.length) {
    throw datasetError('manifest vocabSize no coincide con vocabulary');
  }

  const byId = new Map();
  const byTitle = new Map();
  let maxPopularity = 0;
  for (const item of items) {
    if (!item || typeof item !== 'object') throw datasetError('item no es un objeto');
    const id = Number(item.id);
    if (!Number.isInteger(id)) throw datasetError('item sin id entero');
    if (typeof item.title !== 'string' || item.title.length === 0) {
      throw datasetError('item sin title');
    }
    if (!item.vector || typeof item.vector !== 'object') {
      throw datasetError('item sin vector sparse');
    }
    // The ETL already L2-normalises every vector; compute the norm once here
    // instead of recalculating it for all works on every recommendation call.
    item.norm = Math.sqrt(normSquared(item.vector));
    const popularity = Number(item.popularity) || 0;
    if (popularity > maxPopularity) maxPopularity = popularity;
    byId.set(id, item);
    const titles = Array.isArray(item.titles) ? item.titles : [];
    for (const title of [item.title, ...titles]) {
      const key = normalizeTitle(title);
      if (key && !byTitle.has(key)) byTitle.set(key, item);
    }
  }

  return {
    dir,
    version: raw.version,
    generatedAt: raw.generatedAt ?? null,
    vocabulary,
    idf,
    items,
    byId,
    byTitle,
    maxPopularity,
    maxLogPopularity: maxPopularity > 0 ? Math.log1p(maxPopularity) : 0,
  };
}

// Lazy, cached load. Returns `null` (never throws) when the dataset is absent,
// corrupt or incompatible, which signals the orchestrator to use its fallbacks.
export function loadLocalDataset({ datasetDir = DEFAULT_DATASET_DIR, logger } = {}) {
  const dir = path.resolve(datasetDir);
  const cached = datasetCache.get(dir);
  if (cached) return cached;

  const failedAt = failedCache.get(dir);
  if (failedAt != null && Date.now() - failedAt < NEGATIVE_CACHE_TTL_MS) return null;

  try {
    const dataset = prepareDataset(dir);
    datasetCache.set(dir, dataset);
    failedCache.delete(dir);
    return dataset;
  } catch (err) {
    failedCache.set(dir, Date.now());
    logger?.warn?.(`recomendaciones locales: ${err?.message ?? err}`);
    return null;
  }
}

function entryTitle(entry) {
  return entry?.manga?.name || entry?.title || '';
}

function entryQuantity(entry) {
  const raw = Number(entry?.quantity);
  if (Number.isFinite(raw)) return Math.max(raw, 0);
  return entry ? 1 : 0;
}

function resolveOwnedItem(db, entry, dataset) {
  const mangaId = entry?.mangaId;
  const refId = mangaId ? getRef(db, mangaId, PROVIDER)?.externalId : null;
  if (refId != null && refId !== '') {
    const linked = dataset.byId.get(Number(refId));
    if (linked) return linked;
  }
  const title = normalizeTitle(entryTitle(entry));
  return title ? dataset.byTitle.get(title) ?? null : null;
}

function addScaled(target, source, scale) {
  for (const [key, weight] of Object.entries(source ?? {})) {
    const numeric = Number(weight);
    if (!Number.isFinite(numeric) || numeric === 0) continue;
    target[key] = (target[key] || 0) + numeric * scale;
  }
}

function normSquared(vector) {
  let total = 0;
  for (const weight of Object.values(vector)) total += weight * weight;
  return total;
}

function dotProduct(left, right) {
  let total = 0;
  for (const [key, weight] of Object.entries(left)) {
    const other = right[key];
    if (other) total += weight * other;
  }
  return total;
}

// Maps the local-engine token weights onto the dataset vocabulary: a single-term
// node copies its token weight, a multi-word term averages the tokens it shares.
function tokensToVocabularyVector(tokenWeights, vocabulary) {
  const vector = {};
  for (let index = 0; index < vocabulary.length; index += 1) {
    const tokens = tokenizeText(vocabulary[index]);
    if (tokens.length === 0) continue;
    let sum = 0;
    let matches = 0;
    for (const token of tokens) {
      const weight = tokenWeights[token];
      if (weight) {
        sum += weight;
        matches += 1;
      }
    }
    if (matches > 0) vector[index] = sum / matches;
  }
  return vector;
}

// Profile vector in dataset index space: owned works with a resolvable dataset
// row contribute their own sparse vector (weighted by quantity); works without a
// match fall back to the local taste-profile tokens (title, publisher, genres).
export function buildLocalTasteVector(db, entries, dataset) {
  const vector = {};
  const unresolved = [];
  for (const entry of entries) {
    const quantity = entryQuantity(entry);
    if (quantity <= 0) continue;
    const item = resolveOwnedItem(db, entry, dataset);
    if (item) {
      addScaled(vector, item.vector, quantity);
    } else {
      unresolved.push(entry);
    }
  }
  if (unresolved.length > 0) {
    const profile = buildUserTasteProfile(unresolved, []);
    addScaled(vector, tokensToVocabularyVector(profile.tokenWeights, dataset.vocabulary), 1);
  }
  return vector;
}

function explainMatch(profileVector, itemVector, vocabulary) {
  const contributions = [];
  for (const [key, weight] of Object.entries(itemVector)) {
    const profileWeight = profileVector[key];
    if (!profileWeight || !weight) continue;
    const term = vocabulary[Number(key)];
    if (typeof term === 'string' && term.length > 0) {
      contributions.push({ term, score: profileWeight * weight });
    }
  }
  contributions.sort((left, right) => right.score - left.score);
  return contributions
    .slice(0, REASON_TERMS)
    .map((entry) => entry.term)
    .join(', ');
}

// Scores every dataset work against the profile. Works with no shared term are
// skipped (a zero cosine is not a recommendation), and the result keeps the
// full pool so the caller can apply the shared filters with a buffer.
export function scoreLocalCandidates(db, entries, dataset) {
  const profileVector = buildLocalTasteVector(db, entries, dataset);
  const profileNorm = Math.sqrt(normSquared(profileVector));
  if (!profileNorm) return [];

  const candidates = [];
  for (const item of dataset.items) {
    // `norm` is precomputed in prepareDataset; the fallback keeps hand-built
    // fixtures (and any caller bypassing the loader) working.
    const itemNorm = item.norm ?? Math.sqrt(normSquared(item.vector));
    if (!itemNorm) continue;
    const similarity = dotProduct(profileVector, item.vector) / (profileNorm * itemNorm);
    if (!(similarity > 0)) continue;
    const popularity = Number(item.popularity) || 0;
    const popularityBonus = dataset.maxLogPopularity
      ? (POPULARITY_WEIGHT * Math.log1p(popularity)) / dataset.maxLogPopularity
      : 0;
    candidates.push({
      externalId: String(item.id),
      title: item.title,
      coverUrl: null,
      volumes: item.volumes ?? null,
      genres: Array.isArray(item.genres) ? item.genres.slice() : [],
      isAdult: item.isAdult === true,
      score: Number((similarity + popularityBonus).toFixed(4)),
      reason: explainMatch(profileVector, item.vector, dataset.vocabulary),
    });
  }

  candidates.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return left.title.localeCompare(right.title);
  });
  return candidates;
}

// Convenience entry point: scored dataset candidates + the shared filters, used
// directly (and by tests). Returns `null` when the dataset is unavailable or the
// profile cannot be scored, so the caller falls back.
export function getLocalRecommendations(
  db,
  profileId,
  {
    limit = 10,
    seenTtlDays = 30,
    includeAdult = false,
    now = new Date(),
    datasetDir,
    logger,
  } = {}
) {
  const dataset = loadLocalDataset({ datasetDir, logger });
  if (!dataset) return null;

  const entries = listEntries(db, profileId);
  const candidates = scoreLocalCandidates(db, entries, dataset);
  if (candidates.length === 0) return null;

  const safeLimit = clampAnilistLimit(limit);
  const context = buildRecommendationFilterContext(db, profileId, entries, {
    seenTtlDays,
    includeAdult,
    now,
  });
  const items = selectRecommendationItems(candidates, context, safeLimit);
  markRecommendationsSeen(db, profileId, items, now);

  return {
    provider: 'anilist',
    source: 'dataset',
    inferredCountry: null,
    isConfident: true,
    availableCount: items.length,
    blockedByImportCount: 0,
    items,
    limit: safeLimit,
    inference: null,
    exhausted: items.length < safeLimit,
  };
}
