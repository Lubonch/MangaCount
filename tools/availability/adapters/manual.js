// Manual/curated availability source.
//
// Reads the human-edited `manual.json`, validates it and emits the common
// contract. `source` defaults to `manual` and a stable `externalId` is derived
// from the normalized title + editorial when the editor does not provide one, so
// the generated artifact always satisfies the strict contract.

import fs from 'node:fs';
import {
  DEFAULT_SOURCE,
  availabilityKey,
  normalizeAvailabilityDocument,
} from '../../../shared/availability/validate.js';

// Stable, human-readable id for a manual row. It is only used to dedupe/refresh
// within this source; it is never used to cross-reference AniList.
export function deriveExternalId(item) {
  const key = availabilityKey(item.title, item.editorial);
  const slug = (key ?? `${item.title ?? ''}\u0000${item.editorial ?? ''}`).replace(/\u0000/g, '|');
  return `${DEFAULT_SOURCE}:${slug}`;
}

export function readManualSource({ inputPath }) {
  const raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const doc = normalizeAvailabilityDocument(raw);
  return doc.items.map((item) => ({
    ...item,
    source: item.source || DEFAULT_SOURCE,
    externalId: item.externalId || deriveExternalId(item),
  }));
}
