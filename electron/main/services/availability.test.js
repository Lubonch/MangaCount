import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AvailabilityValidationError,
  availabilityKey,
  collectAvailabilityErrors,
  normalizeAvailabilityDocument,
} from '../../../shared/availability/validate.js';
import {
  DEFAULT_AVAILABILITY_DIR,
  MANUAL_FILENAME,
  NEGATIVE_CACHE_TTL_MS,
  attachAvailability,
  loadAvailability,
  lookupAvailability,
  resetAvailabilityCache,
} from './availability.js';
import { getProfileRecommendations } from './recommendations.js';
import { openDb } from '../db/client.js';
import { createProfile } from '../db/repositories/profiles.js';
import { createManga } from '../db/repositories/mangas.js';
import { upsertEntry } from '../db/repositories/entries.js';
import { publishers } from '../db/repositories/catalogs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DIR = path.join(__dirname, '__fixtures__', 'availability');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mcavail-'));
}

function writeManual(dir, doc) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MANUAL_FILENAME), JSON.stringify(doc));
  return dir;
}

function demoDoc() {
  return JSON.parse(fs.readFileSync(path.join(DEMO_DIR, MANUAL_FILENAME), 'utf8'));
}

function validItem(overrides = {}) {
  return {
    editorial: 'Ivrea',
    title: 'Monster',
    available: true,
    fetchedAt: '2026-12-04T00:00:00Z',
    ...overrides,
  };
}

function validDoc(items = [validItem()]) {
  return { version: 1, items };
}

describe('shared/availability: availabilityKey', () => {
  it('normaliza mayúsculas, acentos y edición, e incluye la editorial', () => {
    assert.equal(
      availabilityKey('Attack on Titan Vol. 2', 'Ovni Press'),
      availabilityKey('ATTACK ON TITÁN VOL. 2', 'ovni press')
    );
    assert.notEqual(availabilityKey('Monster', 'Ivrea'), availabilityKey('Monster', 'Panini'));
  });

  it('devuelve null si falta el título o la editorial', () => {
    assert.equal(availabilityKey('', 'Ivrea'), null);
    assert.equal(availabilityKey('Monster', ''), null);
    assert.equal(availabilityKey(null, null), null);
  });
});

describe('shared/availability: validación del documento', () => {
  it('acepta un documento válido y deriva normalizedTitle y source', () => {
    const doc = normalizeAvailabilityDocument(validDoc([validItem()]));
    assert.equal(doc.version, 1);
    assert.equal(doc.items.length, 1);
    const item = doc.items[0];
    assert.equal(item.source, 'manual');
    assert.equal(item.normalizedTitle, 'monster');
    assert.equal(item.externalId, null);
    assert.equal(item.fetchedAt, '2026-12-04T00:00:00Z');
    assert.equal(item.available, true);
  });

  it('usa updatedAt como alias de fetchedAt cuando falta', () => {
    const doc = normalizeAvailabilityDocument(
      validDoc([{ editorial: 'Ivrea', title: 'Pluto', available: true, updatedAt: '2026-12-01T00:00:00Z' }])
    );
    assert.equal(doc.items[0].fetchedAt, '2026-12-01T00:00:00Z');
  });

  it('preserva available=false y los opcionales válidos', () => {
    const doc = normalizeAvailabilityDocument(
      validDoc([
        validItem({
          available: false,
          source: 'ovni',
          externalId: ' abc ',
          price: 0,
          currency: 'ars',
          url: 'https://example.com/x',
          note: 'sin stock',
        }),
      ])
    );
    const item = doc.items[0];
    assert.equal(item.available, false);
    assert.equal(item.source, 'ovni');
    assert.equal(item.externalId, 'abc');
    assert.equal(item.price, 0);
    assert.equal(item.currency, 'ARS');
    assert.equal(item.url, 'https://example.com/x');
    assert.equal(item.note, 'sin stock');
  });

  it('reporta todos los errores con rutas claras', () => {
    const errors = collectAvailabilityErrors({
      version: 2,
      updatedAt: 'ayer',
      items: [
        { editorial: '', title: '', available: 'si', fetchedAt: '2026-12-04' },
        'no soy objeto',
      ],
    });
    assert.ok(errors.some((e) => e.startsWith('version:')));
    assert.ok(errors.some((e) => e.startsWith('updatedAt:')));
    assert.ok(errors.some((e) => e === 'items[0].editorial: requerido (texto no vacío)'));
    assert.ok(errors.some((e) => e === 'items[0].title: requerido (texto no vacío)'));
    assert.ok(errors.some((e) => e === 'items[0].available: requerido (true o false)'));
    assert.ok(errors.some((e) => e.startsWith('items[0].fetchedAt:')));
    assert.ok(errors.some((e) => e === 'items[1]: debe ser un objeto'));
  });

  it('rechaza campos desconocidos (typos) y explica normalizedTitle', () => {
    const typo = collectAvailabilityErrors(validDoc([{ ...validItem(), avaliable: true }]));
    assert.ok(typo.some((e) => e.includes('items[0].avaliable: campo desconocido')));

    const derived = collectAvailabilityErrors(validDoc([{ ...validItem(), normalizedTitle: 'x' }]));
    assert.ok(derived.some((e) => e.includes('normalizedTitle: campo desconocido')));
  });

  it('rechaza url, precio, moneda y tipos inválidos', () => {
    const scenarios = [
      validItem({ url: 'ftp://x' }),
      validItem({ url: 'no es url' }),
      validItem({ price: -1 }),
      validItem({ price: 'diez' }),
      validItem({ currency: 'ARSX' }),
      validItem({ source: '' }),
      validItem({ externalId: '  ' }),
      validItem({ note: 5 }),
      validItem({ fetchedAt: undefined }),
    ];
    for (const item of scenarios) {
      const errors = collectAvailabilityErrors(validDoc([item]));
      assert.ok(errors.length > 0, `debería fallar: ${JSON.stringify(item)}`);
    }
  });

  it('rechaza items que no son lista o documentos que no son objeto', () => {
    assert.deepEqual(collectAvailabilityErrors(null), ['documento: debe ser un objeto con version e items']);
    assert.ok(collectAvailabilityErrors({ version: 1, items: 'nope' }).includes('items: debe ser una lista'));
  });

  it('normalizeAvailabilityDocument lanza AvailabilityValidationError con la lista', () => {
    assert.throws(
      () => normalizeAvailabilityDocument({ version: 1, items: [{}] }),
      (err) => err instanceof AvailabilityValidationError && err.errors.length >= 3
    );
  });
});

describe('services/availability: carga lazy', () => {
  beforeEach(() => resetAvailabilityCache());

  it('carga el fixture demo, cachea una copia e indexa por clave', () => {
    const first = loadAvailability({ availabilityDir: DEMO_DIR });
    const second = loadAvailability({ availabilityDir: DEMO_DIR });
    assert.ok(first);
    assert.equal(first, second);
    assert.equal(first.items.length, 3);
    assert.equal(first.byKey.get(availabilityKey('Monster', 'Ivrea')).available, true);
    assert.equal(first.byKey.get(availabilityKey('Pluto', 'Ivrea')).available, false);
    assert.equal(first.byKey.get(availabilityKey('Monster', 'Panini')).available, true);
  });

  it('carga el manual.json de producción (vacío)', () => {
    const index = loadAvailability({ availabilityDir: DEFAULT_AVAILABILITY_DIR });
    assert.ok(index);
    assert.equal(index.version, 1);
    assert.deepEqual(index.items, []);
  });

  it('archivo ausente devuelve null y avisa al logger', () => {
    const warnings = [];
    const dir = tempDir();
    assert.equal(loadAvailability({ availabilityDir: dir, logger: { warn: (m) => warnings.push(m) } }), null);
    assert.equal(warnings.length, 1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('JSON corrupto o schema inválido devuelve null sin lanzar', () => {
    const badJson = tempDir();
    fs.writeFileSync(path.join(badJson, MANUAL_FILENAME), '{ no json');
    assert.equal(loadAvailability({ availabilityDir: badJson }), null);

    const wrongVersion = writeManual(tempDir(), { version: 99, items: [] });
    assert.equal(loadAvailability({ availabilityDir: wrongVersion }), null);

    const badItem = writeManual(tempDir(), validDoc([{ title: 'X' }]));
    assert.equal(loadAvailability({ availabilityDir: badItem }), null);
  });

  it('cachea negativamente un archivo corrupto sin re-leer ni re-loguear', () => {
    const dir = writeManual(tempDir(), { version: 99, items: [] });
    let warnings = 0;
    const logger = { warn: () => (warnings += 1) };
    assert.equal(loadAvailability({ availabilityDir: dir, logger }), null);
    assert.equal(loadAvailability({ availabilityDir: dir, logger }), null);
    assert.equal(warnings, 1);

    // Clearing the cache makes it retry immediately (same as waiting for the TTL).
    resetAvailabilityCache();
    assert.equal(loadAvailability({ availabilityDir: dir, logger }), null);
    assert.equal(warnings, 2);
    assert.ok(NEGATIVE_CACHE_TTL_MS > 0);
  });

  it('desempata por fetchedAt: misma clave y mismo externalId conservan el más nuevo', () => {
    const dir = writeManual(
      tempDir(),
      validDoc([
        validItem({ title: 'Monster', available: false, fetchedAt: '2026-01-01T00:00:00Z' }),
        validItem({ title: 'Monster', available: true, fetchedAt: '2026-12-01T00:00:00Z' }),
        validItem({
          title: 'Pluto',
          externalId: 'pluto',
          available: false,
          fetchedAt: '2026-01-01T00:00:00Z',
        }),
        validItem({
          title: 'Pluto Reeditado',
          externalId: 'pluto',
          available: true,
          fetchedAt: '2026-12-01T00:00:00Z',
        }),
      ])
    );
    const index = loadAvailability({ availabilityDir: dir });
    assert.equal(index.byKey.get(availabilityKey('Monster', 'Ivrea')).available, true);
    // The newest externalId row is the "Pluto Reeditado" title, and only it survives.
    assert.ok(index.byKey.has(availabilityKey('Pluto Reeditado', 'Ivrea')));
    assert.ok(!index.byKey.has(availabilityKey('Pluto', 'Ivrea')));
    assert.equal(index.byKey.size, 2);
  });
});

describe('services/availability: join y attach', () => {
  beforeEach(() => resetAvailabilityCache());

  it('hace match por título normalizado + editorial (publisher o editorial)', () => {
    const index = loadAvailability({ availabilityDir: DEMO_DIR });
    assert.equal(lookupAvailability({ title: 'MONSTER', publisher: 'ivrea' }, index).available, true);
    assert.equal(lookupAvailability({ title: 'Pluto', editorial: 'IVREA' }, index).available, false);
    // Same title, another editorial -> that editorial's row.
    assert.equal(lookupAvailability({ title: 'Monster', publisher: 'Panini' }, index).available, true);
    // Without editorial, the title alone is not enough.
    assert.equal(lookupAvailability({ title: 'Monster' }, index), null);
    assert.equal(lookupAvailability({ title: 'Otra', publisher: 'Ivrea' }, index), null);
    assert.equal(lookupAvailability(null, index), null);
    assert.equal(lookupAvailability({ title: 'Monster', publisher: 'Ivrea' }, null), null);
  });

  it('adjunta availability sin tocar score, orden ni campos existentes', () => {
    const items = [
      { title: 'Monster', publisher: 'Ivrea', score: 5, reason: 'x' },
      { title: 'Pluto', publisher: 'Ivrea', score: 3, reason: 'y' },
      { title: 'Monster', publisher: 'Panini', score: 1, reason: 'z' },
      { title: 'Monster', score: 0.5, reason: 'sin editorial' },
    ];
    const enriched = attachAvailability(items, { availabilityDir: DEMO_DIR });
    assert.notEqual(enriched, items);
    assert.deepEqual(
      enriched.map((item) => [item.title, item.score, item.reason]),
      items.map((item) => [item.title, item.score, item.reason])
    );
    assert.deepEqual(enriched[0].availability, {
      source: 'manual',
      editorial: 'Ivrea',
      available: true,
      fetchedAt: '2026-12-04T00:00:00Z',
      externalId: 'demo-ivrea-monster',
      url: 'https://example.com/monster',
      note: 'DEMO',
    });
    assert.equal(enriched[1].availability.available, false);
    assert.equal(enriched[2].availability.available, true);
    assert.equal(enriched[3].availability, undefined);
    // The original objects are not mutated.
    assert.equal(items[0].availability, undefined);
  });

  it('sin archivo o sin match devuelve la misma lista (no bloquea)', () => {
    const items = [{ title: 'Otra', publisher: 'Ivrea', score: 1 }];
    const missing = tempDir();
    assert.equal(attachAvailability(items, { availabilityDir: missing }), items);
    assert.equal(attachAvailability(items, { availabilityDir: DEMO_DIR }), items);
    assert.equal(attachAvailability([], { availabilityDir: DEMO_DIR }).length, 0);
    assert.equal(attachAvailability(null, { availabilityDir: DEMO_DIR }), null);
    fs.rmSync(missing, { recursive: true, force: true });
  });

  it('getProfileRecommendations adjunta disponibilidad sin cambiar orden ni score', async () => {
    const dataDir = tempDir();
    const emptyDataset = tempDir();
    const db = openDb(dataDir);
    try {
      const profile = createProfile(db, 'yo');
      const { default: catalog } = await import('../../../shared/recommendations/catalog.json', {
        with: { type: 'json' },
      });
      const owned = catalog.find((entry) => entry.publisher === 'Ivrea');
      const ivrea = publishers.create(db, 'Ivrea');
      const manga = createManga(db, { name: owned.title, volumes: 5, publisherId: ivrea.id });
      upsertEntry(db, { mangaId: manga.id, profileId: profile.id, quantity: 5 });

      const availabilityDir = writeManual(
        tempDir(),
        validDoc(
          catalog.map((entry) =>
            validItem({ editorial: entry.publisher, title: entry.title, available: true })
          )
        )
      );
      resetAvailabilityCache();

      const result = await getProfileRecommendations(db, profile.id, 5, {
        source: 'local',
        datasetDir: emptyDataset,
        availabilityDir,
        now: new Date('2026-06-01T00:00:00Z'),
      });

      assert.ok(result.items.length > 0);
      for (const item of result.items) {
        assert.ok(item.publisher, 'las candidatas de catálogo traen publisher');
        assert.ok(item.availability, `sin availability en ${item.title}`);
        assert.equal(item.availability.available, true);
      }
      const scores = result.items.map((item) => item.score);
      assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
    } finally {
      db.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(emptyDataset, { recursive: true, force: true });
    }
  });
});
