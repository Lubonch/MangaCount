// Port of RecommendationService.cs to Node, using shared/recommendations in JS
// (LocalRecommendationEngine.cs is NOT ported: the JS is the reference implementation).
// Preserved semantics: limit clamp 1-10, guaranteed local fallback, optional
// remote reranking with try/catch (no providers configured by default -> local).
// Hook: future providers implement `rerank(context)` and are listed in `providers`.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recommendManga } from '../../../shared/recommendations/recommendationEngine.js';
import { normalizeTitle } from '../../../shared/recommendations/normalize.js';
import { listEntries } from '../db/repositories/entries.js';
import {
  buildRecommendationFilterContext,
  clampAnilistLimit,
  getAnilistCandidatePool,
  markRecommendationsSeen,
  selectRecommendationItems,
} from './anilist-recommendations.js';
import { attachAvailability } from './availability.js';
import { loadLocalDataset, scoreLocalCandidates } from './local-recommendations.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHARED_DIR = path.resolve(__dirname, '../../../shared/recommendations');

function loadJson(name) {
  return JSON.parse(fs.readFileSync(path.join(SHARED_DIR, name), 'utf8'));
}

let cache = null;
function sharedData() {
  cache ??= {
    catalog: loadJson('catalog.json'),
    publisherCountries: loadJson('publisher-countries.json'),
  };
  return cache;
}

// Extension point for remote reranking: each provider is
// `{ name, rerank({entries, baseItems, inferredCountry, limit}) => items[]|null }`.
// By default there is none (the local fallback always responds); they can be
// injected by parameter (tests or another phase).

export function clampLimit(limit) {
  return Math.min(10, Math.max(1, Number.isInteger(limit) ? limit : 10));
}

export async function getRecommendations(db, profileId, limit = 10, { providers = [] } = {}) {
  if (!Number.isInteger(profileId) || profileId <= 0) {
    throw new Error('profileId inválido');
  }
  const safeLimit = clampLimit(limit);
  const entries = listEntries(db, profileId);
  const { catalog, publisherCountries } = sharedData();
  const local = recommendManga({ entries, catalog, publisherCountries, limit: safeLimit });

  if (!local.isConfident || !local.inferredCountry || local.items.length === 0) {
    return toResponse(local, safeLimit);
  }

  for (const provider of providers) {
    try {
      const reranked = await provider.rerank({
        entries,
        baseItems: local.items,
        inferredCountry: local.inferredCountry,
        limit: safeLimit,
      });
      if (Array.isArray(reranked) && reranked.length > 0) {
        return toResponse({ ...local, provider: provider.name, items: reranked.slice(0, safeLimit) }, safeLimit);
      }
    } catch {
      // Local fallback (same as the C# catch).
    }
  }
  return toResponse(local, safeLimit);
}

function toResponse(local, limit) {
  return {
    provider: local.provider,
    inferredCountry: local.inferredCountry,
    isConfident: local.isConfident,
    availableCount: local.items.length,
    blockedByImportCount: local.blockedByImportCount ?? 0,
    items: local.items,
    limit,
    inference: local.inference ?? null,
  };
}

export const RECOMMENDATION_SOURCES = ['auto', 'local', 'anilist'];

export function normalizeRecommendationSource(source) {
  return RECOMMENDATION_SOURCES.includes(source) ? source : 'auto';
}

function candidateTitleKey(candidate) {
  return normalizeTitle(candidate?.title);
}

// Merges source lists preserving priority order (dataset -> AniList -> catalog)
// and deduplicating by AniList id or normalised title, so the single filter pass
// never returns the same work twice.
function mergeCandidateLists(...lists) {
  const seenIds = new Set();
  const seenTitles = new Set();
  const merged = [];
  for (const list of lists) {
    for (const candidate of list) {
      if (!candidate) continue;
      const titleKey = candidateTitleKey(candidate);
      const hasExternalId = candidate.externalId != null && candidate.externalId !== '';
      if (hasExternalId) {
        const idKey = String(candidate.externalId);
        if (seenIds.has(idKey)) continue;
        if (titleKey && seenTitles.has(titleKey)) continue;
        seenIds.add(idKey);
      } else if (!titleKey || seenTitles.has(titleKey)) {
        continue;
      }
      if (titleKey) seenTitles.add(titleKey);
      merged.push(candidate);
    }
  }
  return merged;
}

// Orchestrates the three recommendation sources with a single filter/feedback
// layer:
//   1. local dataset (offline, preferred when available),
//   2. live AniList graph (fills when the dataset is short or forced `anilist`),
//   3. fixed catalog engine (last resort, also supplies market inference).
// `source = 'local'` uses only the dataset; `'anilist'` only the live graph; both
// fall back to the catalog on error/absence. `auto` combines them in order.
export async function getProfileRecommendations(
  db,
  profileId,
  limit = 10,
  {
    source = 'auto',
    seenTtlDays = 30,
    includeAdult = false,
    enabled = true,
    fetchImpl = fetch,
    timeoutMs = 12000,
    now = new Date(),
    datasetDir,
    availabilityDir,
    logger,
  } = {}
) {
  if (!Number.isInteger(profileId) || profileId <= 0) {
    throw new Error('profileId inválido');
  }

  const safeLimit = clampAnilistLimit(limit);
  const resolvedSource = normalizeRecommendationSource(source);
  const entries = listEntries(db, profileId);

  let datasetCandidates = [];
  let datasetAvailable = false;
  if (resolvedSource !== 'anilist') {
    const dataset = loadLocalDataset({ datasetDir, logger });
    datasetAvailable = Boolean(dataset);
    if (dataset) datasetCandidates = scoreLocalCandidates(db, entries, dataset);
  }

  const context = buildRecommendationFilterContext(db, profileId, entries, {
    seenTtlDays,
    includeAdult,
    now,
  });

  let candidates = datasetCandidates;
  let items = selectRecommendationItems(candidates, context, safeLimit);
  let anilistUsed = false;

  const wantsAnilist = resolvedSource !== 'local' && enabled !== false;
  if (wantsAnilist && (resolvedSource === 'anilist' || items.length < safeLimit)) {
    try {
      const anilistCandidates = await getAnilistCandidatePool(db, profileId, {
        includeAdult,
        fetchImpl,
        timeoutMs,
        now,
      });
      if (anilistCandidates && anilistCandidates.length > 0) {
        anilistUsed = true;
        candidates = mergeCandidateLists(datasetCandidates, anilistCandidates);
        items = selectRecommendationItems(candidates, context, safeLimit);
      }
    } catch {
      // Live AniList is a fallback: keep whatever the dataset already produced.
    }
  }

  // Catalog usage depends on the source contract: `auto` always completes up to
  // the limit; a forced source only falls back on error/absence (never mixes a
  // short-but-healthy source with the catalog).
  const catalogNeeded =
    resolvedSource === 'auto'
      ? items.length < safeLimit
      : resolvedSource === 'local'
        ? !datasetAvailable || datasetCandidates.length === 0
        : !anilistUsed;

  let catalog = null;
  if (catalogNeeded) {
    catalog = await getRecommendations(db, profileId, safeLimit, { providers: [] });
    candidates = mergeCandidateLists(candidates, catalog.items);
    items = selectRecommendationItems(candidates, context, safeLimit);
  }

  markRecommendationsSeen(db, profileId, items, now);

  // Editorial availability is informational: attached after selection and seen
  // marking, so it cannot change score, order, filters, limit or feedback.
  const itemsWithAvailability = attachAvailability(items, { availabilityDir, logger });

  const usedSources = [];
  if (datasetCandidates.length > 0) usedSources.push('dataset');
  if (anilistUsed) usedSources.push('anilist');
  if (catalog && catalog.items.length > 0) usedSources.push('local');

  const hasExternalItems = items.some((item) => item.externalId != null);
  return {
    provider: hasExternalItems ? 'anilist' : 'local',
    source: usedSources.length === 0 ? 'local' : usedSources.join('+'),
    inferredCountry: catalog?.inferredCountry ?? null,
    isConfident: hasExternalItems ? true : catalog?.isConfident ?? false,
    availableCount: items.length,
    blockedByImportCount: catalog?.blockedByImportCount ?? 0,
    items: itemsWithAvailability,
    limit: safeLimit,
    inference: catalog?.inference ?? null,
    exhausted: items.length < safeLimit,
  };
}
