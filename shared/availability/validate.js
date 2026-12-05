// Availability data contract shared by the manual/curated source and the
// runtime loader.
//
// The editable source is `shared/availability/manual.json`, a small, versioned
// document. It is intentionally human-first: `normalizedTitle` is derived from
// `title` with the same normalization used by the recommendation engine, so the
// editor never has to hand-maintain a second copy of the key. Unknown item
// fields are rejected to catch typos (`avaliable`, `editoral`, ...) instead of
// silently dropping data.
//
// Two layers, deliberately:
//
// - The **manual source** (`manual.json`) is human-first. `source` defaults to
//   `manual` and `externalId` may be omitted; the builder fills both with a
//   stable derived id before emitting the artifact. `normalizedTitle` is derived
//   from `title` with the recommendation normalizer, so the editor never
//   hand-maintains a second copy of the key.
// - The **artifact contract** (`dataset.json.gz`) consumed at runtime is strict:
//   `source`, `externalId`, `editorial`, `title`, `normalizedTitle`, `available`
//   and `fetchedAt` are all required (see the aspec change
//   `disponibilidad-editorial`). `price`, `currency`, `url` and `note` stay
//   optional. `available` is a boolean only when the source asserts it: an item
//   that is not present means "no data", which is different from "out of stock".

import { normalizeTitle, normalizePublisher } from '../recommendations/normalize.js';

export const SUPPORTED_AVAILABILITY_VERSION = 1;
export const DEFAULT_SOURCE = 'manual';
export const MANUAL_FILENAME = 'manual.json';
export const DATASET_FILENAME = 'dataset.json.gz';
export const MANIFEST_FILENAME = 'manifest.json';

const ITEM_FIELDS = new Set([
  'source',
  'externalId',
  'editorial',
  'title',
  'available',
  'fetchedAt',
  'updatedAt',
  'price',
  'currency',
  'url',
  'note',
]);

const ARTIFACT_ITEM_FIELDS = new Set([
  'source',
  'externalId',
  'editorial',
  'title',
  'normalizedTitle',
  'available',
  'fetchedAt',
  'price',
  'currency',
  'url',
  'note',
]);

// ISO-8601 timestamp with an explicit time and zone (e.g. 2026-12-05T00:00:00Z).
// A bare date is rejected so `fetchedAt` always identifies the exact refresh.
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

export class AvailabilityValidationError extends Error {
  constructor(errors) {
    super(`disponibilidad inválida:\n- ${errors.join('\n- ')}`);
    this.name = 'AvailabilityValidationError';
    this.errors = errors;
  }
}

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isIsoTimestamp(value) {
  return typeof value === 'string' && ISO_TIMESTAMP.test(value) && !Number.isNaN(Date.parse(value));
}

function validateUrl(value, at, errors) {
  if (!isNonEmptyString(value)) {
    errors.push(`${at}.url: si está, debe ser texto no vacío`);
    return;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      errors.push(`${at}.url: debe usar http(s)`);
    }
  } catch {
    errors.push(`${at}.url: debe ser una URL válida`);
  }
}

function validateOptionalFields(item, at, errors) {
  if (item.url != null) {
    validateUrl(item.url, at, errors);
  }
  if (item.note != null && typeof item.note !== 'string') {
    errors.push(`${at}.note: si está, debe ser texto`);
  }
  if (
    item.price != null &&
    !(typeof item.price === 'number' && Number.isFinite(item.price) && item.price >= 0)
  ) {
    errors.push(`${at}.price: si está, debe ser un número mayor o igual a 0`);
  }
  if (item.currency != null && !(typeof item.currency === 'string' && /^[A-Za-z]{3}$/.test(item.currency))) {
    errors.push(`${at}.currency: si está, debe ser un código de 3 letras`);
  }
}

function validateItem(item, index, errors) {
  const at = `items[${index}]`;
  if (!isPlainObject(item)) {
    errors.push(`${at}: debe ser un objeto`);
    return;
  }

  for (const key of Object.keys(item)) {
    if (!ITEM_FIELDS.has(key)) {
      const hint = key === 'normalizedTitle' ? ' (se deriva automáticamente de title)' : '';
      errors.push(`${at}.${key}: campo desconocido${hint}`);
    }
  }

  if (!isNonEmptyString(item.editorial)) {
    errors.push(`${at}.editorial: requerido (texto no vacío)`);
  }
  if (!isNonEmptyString(item.title)) {
    errors.push(`${at}.title: requerido (texto no vacío)`);
  }
  if (typeof item.available !== 'boolean') {
    errors.push(`${at}.available: requerido (true o false)`);
  }

  const fetchedAt = item.fetchedAt ?? item.updatedAt;
  if (!isIsoTimestamp(fetchedAt)) {
    errors.push(
      `${at}.fetchedAt: requerido (fecha ISO-8601 con hora y zona, ej. 2026-12-05T00:00:00Z)`
    );
  } else if (item.updatedAt != null && !isIsoTimestamp(item.updatedAt)) {
    errors.push(`${at}.updatedAt: si está, debe ser una fecha ISO-8601`);
  }

  if (item.source != null && !isNonEmptyString(item.source)) {
    errors.push(`${at}.source: si está, debe ser texto no vacío`);
  }
  if (item.externalId != null && !isNonEmptyString(item.externalId)) {
    errors.push(`${at}.externalId: si está, debe ser texto no vacío`);
  }
  validateOptionalFields(item, at, errors);
}

// Returns every validation error (empty array = valid). Used by tests and by the
// CLI validator so the editor sees all problems at once instead of one at a time.
export function collectAvailabilityErrors(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return ['documento: debe ser un objeto con version e items'];
  }
  if (doc.version !== SUPPORTED_AVAILABILITY_VERSION) {
    errors.push(
      `version: se esperaba ${SUPPORTED_AVAILABILITY_VERSION} y llegó ${JSON.stringify(doc.version)}`
    );
  }
  if (doc.updatedAt != null && !isIsoTimestamp(doc.updatedAt)) {
    errors.push('updatedAt: si está, debe ser una fecha ISO-8601');
  }
  if (!Array.isArray(doc.items)) {
    errors.push('items: debe ser una lista');
    return errors;
  }
  doc.items.forEach((item, index) => validateItem(item, index, errors));
  return errors;
}

// Validates and returns the normalized contract, or throws a single error with
// every problem listed. An invalid document is rejected as a whole: a partially
// loaded file would silently hide bad rows.
export function normalizeAvailabilityDocument(doc) {
  const errors = collectAvailabilityErrors(doc);
  if (errors.length > 0) throw new AvailabilityValidationError(errors);
  return {
    version: doc.version,
    updatedAt: doc.updatedAt ?? null,
    items: doc.items.map(normalizeAvailabilityItem),
  };
}

export function normalizeAvailabilityItem(item) {
  const normalized = {
    source: isNonEmptyString(item.source) ? item.source.trim() : DEFAULT_SOURCE,
    externalId: isNonEmptyString(item.externalId) ? item.externalId.trim() : null,
    editorial: item.editorial.trim(),
    title: item.title.trim(),
    normalizedTitle: normalizeTitle(item.title),
    available: item.available === true,
    fetchedAt: item.fetchedAt ?? item.updatedAt,
  };
  if (item.price != null) normalized.price = item.price;
  if (item.currency != null) normalized.currency = item.currency.toUpperCase();
  if (item.url != null) normalized.url = item.url.trim();
  if (item.note != null) normalized.note = item.note;
  return normalized;
}

function validateArtifactItem(item, index, errors) {
  const at = `items[${index}]`;
  if (!isPlainObject(item)) {
    errors.push(`${at}: debe ser un objeto`);
    return;
  }

  for (const key of Object.keys(item)) {
    if (!ARTIFACT_ITEM_FIELDS.has(key)) {
      errors.push(`${at}.${key}: campo desconocido en el artefacto`);
    }
  }

  if (!isNonEmptyString(item.source)) {
    errors.push(`${at}.source: requerido (texto no vacío)`);
  }
  if (!isNonEmptyString(item.externalId)) {
    errors.push(`${at}.externalId: requerido (texto no vacío)`);
  }
  if (!isNonEmptyString(item.editorial)) {
    errors.push(`${at}.editorial: requerido (texto no vacío)`);
  }
  if (!isNonEmptyString(item.title)) {
    errors.push(`${at}.title: requerido (texto no vacío)`);
  }
  if (typeof item.normalizedTitle !== 'string') {
    errors.push(`${at}.normalizedTitle: requerido (texto)`);
  } else if (item.normalizedTitle !== normalizeTitle(item.title)) {
    errors.push(`${at}.normalizedTitle: no coincide con normalizeTitle(title)`);
  }
  if (typeof item.available !== 'boolean') {
    errors.push(`${at}.available: requerido (true o false)`);
  }
  if (!isIsoTimestamp(item.fetchedAt)) {
    errors.push(`${at}.fetchedAt: requerido (fecha ISO-8601 con hora y zona)`);
  }
  validateOptionalFields(item, at, errors);
}

// The runtime consumes the generated artifact, so it is validated against the
// full contract (including `source`, `externalId` and `normalizedTitle`).
export function collectArtifactErrors(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return ['dataset: debe ser un objeto con version e items'];
  }
  if (doc.version !== SUPPORTED_AVAILABILITY_VERSION) {
    errors.push(
      `version: se esperaba ${SUPPORTED_AVAILABILITY_VERSION} y llegó ${JSON.stringify(doc.version)}`
    );
  }
  if (doc.generatedAt != null && !isIsoTimestamp(doc.generatedAt)) {
    errors.push('generatedAt: si está, debe ser una fecha ISO-8601');
  }
  if (
    doc.sources != null &&
    (!Array.isArray(doc.sources) || doc.sources.some((source) => !isNonEmptyString(source)))
  ) {
    errors.push('sources: si está, debe ser una lista de textos no vacíos');
  }
  if (!Array.isArray(doc.items)) {
    errors.push('items: debe ser una lista');
    return errors;
  }
  doc.items.forEach((item, index) => validateArtifactItem(item, index, errors));
  return errors;
}

export function normalizeArtifactDocument(doc) {
  const errors = collectArtifactErrors(doc);
  if (errors.length > 0) throw new AvailabilityValidationError(errors);
  return {
    version: doc.version,
    generatedAt: doc.generatedAt ?? null,
    sources: Array.isArray(doc.sources) ? doc.sources.slice() : [],
    items: doc.items.map((item) => ({ ...item })),
  };
}

// Join key for the runtime: normalized title + normalized editorial. The
// editorial is required, so a title match in a different publisher never produces
// a false positive. `externalId` is *not* part of this key: it identifies the
// source row for dedupe/refresh, not the cross-reference with AniList.
export function availabilityKey(title, editorial) {
  const normalizedTitle = normalizeTitle(title);
  const normalizedEditorial = normalizePublisher(editorial);
  if (!normalizedTitle || !normalizedEditorial) return null;
  return `${normalizedTitle}\u0000${normalizedEditorial}`;
}
