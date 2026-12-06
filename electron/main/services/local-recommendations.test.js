import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { openDb } from '../db/client.js';
import { createProfile } from '../db/repositories/profiles.js';
import { createManga } from '../db/repositories/mangas.js';
import { listEntries, upsertEntry } from '../db/repositories/entries.js';
import { upsertRef } from '../db/repositories/manga-external-refs.js';
import { dismiss, markSeen } from '../db/repositories/recommendation-feedback.js';
import {
  DEFAULT_DATASET_DIR,
  buildLocalTasteVector,
  getLocalRecommendations,
  loadLocalDataset,
  resetLocalDatasetCache,
  scoreLocalCandidates,
} from './local-recommendations.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(__dirname, '__fixtures__', 'recommendation-dataset');
const NOW = new Date('2026-06-01T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const iso = (daysAgo) => new Date(NOW.getTime() - daysAgo * DAY).toISOString();

function writePayload(dir, payload, manifest = {}) {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const gz = zlib.gzipSync(raw, { level: 9 });
  fs.writeFileSync(path.join(dir, 'dataset.json.gz'), gz);
  const base = {
    version: 1,
    generatedAt: '2026-12-04T00:00:00Z',
    anilistSnapshot: '2026-12-04',
    topN: 8,
    vocabSize: Array.isArray(payload?.vocabulary) ? payload.vocabulary.length : 0,
    count: Array.isArray(payload?.items) ? payload.items.length : 0,
    sha256: crypto.createHash('sha256').update(gz).digest('hex'),
    bytes: gz.length,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...base, ...manifest }, null, 2));
}

const payload = () => JSON.parse(
  zlib.gunzipSync(fs.readFileSync(path.join(FIXTURE_DIR, 'dataset.json.gz'))).toString('utf8')
);

function copyFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcdataset-'));
  fs.copyFileSync(path.join(FIXTURE_DIR, 'dataset.json.gz'), path.join(dir, 'dataset.json.gz'));
  fs.copyFileSync(path.join(FIXTURE_DIR, 'manifest.json'), path.join(dir, 'manifest.json'));
  return dir;
}

describe('services/local-recommendations: loadLocalDataset', () => {
  beforeEach(() => resetLocalDatasetCache());

  it('carga el dataset de fixture y cachea una sola copia', () => {
    const first = loadLocalDataset({ datasetDir: FIXTURE_DIR });
    const second = loadLocalDataset({ datasetDir: FIXTURE_DIR });
    assert.ok(first);
    assert.equal(first, second);
    assert.equal(first.items.length, 8);
    assert.equal(first.byId.get(1001).title, 'Alpha');
    assert.equal(first.byTitle.get('gamma').title, 'Gamma');
    assert.equal(first.maxPopularity, 2000);
    // The L2 norm is precomputed once at load time.
    for (const item of first.items) {
      assert.equal(typeof item.norm, 'number');
    }
    assert.ok(Math.abs(first.byId.get(1003).norm - 1) < 1e-9);
  });

  it('dataset ausente devuelve null sin lanzar y avisa al logger', () => {
    const warnings = [];
    const missing = fs.mkdtempSync(path.join(os.tmpdir(), 'mcempty-'));
    assert.equal(
      loadLocalDataset({ datasetDir: missing, logger: { warn: (m) => warnings.push(m) } }),
      null
    );
    assert.equal(warnings.length, 1);
    fs.rmSync(missing, { recursive: true, force: true });
  });

  it('checksum corrupto devuelve null', () => {
    const copy = copyFixture();
    const file = path.join(copy, 'dataset.json.gz');
    fs.writeFileSync(file, Buffer.concat([fs.readFileSync(file), Buffer.from([0])]));
    assert.equal(loadLocalDataset({ datasetDir: copy }), null);
    fs.rmSync(copy, { recursive: true, force: true });
  });

  it('cachea negativamente un dataset corrupto sin re-leer ni re-loguear', () => {
    const copy = copyFixture();
    const file = path.join(copy, 'dataset.json.gz');
    fs.writeFileSync(file, Buffer.concat([fs.readFileSync(file), Buffer.from([0])]));
    let warnings = 0;
    const logger = { warn: () => (warnings += 1) };
    assert.equal(loadLocalDataset({ datasetDir: copy, logger }), null);
    assert.equal(loadLocalDataset({ datasetDir: copy, logger }), null);
    assert.equal(warnings, 1);
    // Clearing the cache (or waiting for the TTL) makes it retry.
    resetLocalDatasetCache();
    assert.equal(loadLocalDataset({ datasetDir: copy, logger }), null);
    assert.equal(warnings, 2);
    fs.rmSync(copy, { recursive: true, force: true });
  });

  it('gzip ilegible (checksum consistente) devuelve null', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'mcbadgz-'));
    const bytes = Buffer.from('esto no es gzip');
    fs.writeFileSync(path.join(copy, 'dataset.json.gz'), bytes);
    fs.writeFileSync(
      path.join(copy, 'manifest.json'),
      JSON.stringify({ version: 1, sha256: crypto.createHash('sha256').update(bytes).digest('hex') })
    );
    assert.equal(loadLocalDataset({ datasetDir: copy }), null);
    fs.rmSync(copy, { recursive: true, force: true });
  });

  it('manifest inválido o incompatible devuelve null', () => {
    const scenarios = [
      (d) => fs.writeFileSync(path.join(d, 'manifest.json'), '{ no json'),
      (d) => writePayload(d, payload(), { version: 99 }),
      (d) => writePayload(d, payload(), { count: 999 }),
      (d) => writePayload(d, payload(), { vocabSize: 999 }),
      (d) => writePayload(d, { ...payload(), version: 2 }),
      (d) => writePayload(d, { ...payload(), vocabulary: ['a'], idf: [1, 2] }),
      (d) => writePayload(d, { ...payload(), items: 'nope' }),
      (d) => writePayload(d, { ...payload(), items: [{ title: 'sin id', vector: {} }] }),
      (d) => writePayload(d, { ...payload(), items: [{ id: 1, vector: {} }] }),
      (d) => writePayload(d, { ...payload(), items: [{ id: 1, title: 'X' }] }),
    ];
    for (const mutate of scenarios) {
      const copy = copyFixture();
      mutate(copy);
      assert.equal(loadLocalDataset({ datasetDir: copy }), null);
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });

  it('acepta un manifest sin count/vocabSize enteros', () => {
    const copy = copyFixture();
    const manifest = JSON.parse(fs.readFileSync(path.join(copy, 'manifest.json'), 'utf8'));
    delete manifest.count;
    delete manifest.vocabSize;
    fs.writeFileSync(path.join(copy, 'manifest.json'), JSON.stringify(manifest));
    assert.ok(loadLocalDataset({ datasetDir: copy }));
    fs.rmSync(copy, { recursive: true, force: true });
  });

  it('el dataset real commiteado carga y es compatible', () => {
    const dataset = loadLocalDataset({ datasetDir: DEFAULT_DATASET_DIR });
    assert.ok(dataset, 'el dataset versionado debe cargar');
    assert.equal(dataset.version, 1);
    assert.ok(dataset.items.length > 0);
  });
});

describe('services/local-recommendations: perfil y scoring', () => {
  let dir;
  let db;
  let profile;
  let dataset;

  beforeEach(() => {
    resetLocalDatasetCache();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcprofile-'));
    db = openDb(dir);
    profile = createProfile(db, 'yo');
    dataset = loadLocalDataset({ datasetDir: FIXTURE_DIR });
  });

  afterEach(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function own(name, { externalId = null, quantity = 1 } = {}) {
    const manga = createManga(db, { name });
    upsertEntry(db, { mangaId: manga.id, profileId: profile.id, quantity });
    if (externalId != null) upsertRef(db, { mangaId: manga.id, provider: 'anilist', externalId });
    return manga;
  }

  const rows = () => listEntries(db, profile.id);

  it('resuelve la obra owned por MangaExternalRef', () => {
    own('Mi Alpha', { externalId: 1001 });
    const vector = buildLocalTasteVector(db, rows(), dataset);
    assert.ok(vector['0'] > 0);
    assert.ok(vector['3'] > 0);
  });

  it('resuelve por título normalizado cuando no hay vínculo externo', () => {
    own('ALPHA', { externalId: null });
    const rowsValue = rows();
    const vector = buildLocalTasteVector(db, rowsValue, dataset);
    assert.ok(vector['0'] > 0);
    assert.ok(vector['3'] > 0);
  });

  it('cae a los tokens del motor local para obras fuera del dataset', () => {
    own('Action Story', { externalId: 999999 });
    const rowsValue = rows();
    const vector = buildLocalTasteVector(db, rowsValue, dataset);
    assert.ok(vector['0'] > 0, 'el token "action" debe mapear a la vocab');
  });

  it('ignora cantidades cero y perfiles sin señal', () => {
    own('Alpha', { externalId: 1001, quantity: 0 });
    const zeroEntries = listEntries(db, profile.id);
    assert.deepEqual(buildLocalTasteVector(db, zeroEntries, dataset), {});
    assert.deepEqual(scoreLocalCandidates(db, zeroEntries, dataset), []);
  });

  it('ordena por coseno y desempata por popularidad', () => {
    own('Mi Alpha', { externalId: 1001 });
    const rowsValue = rows();
    const candidates = scoreLocalCandidates(db, rowsValue, dataset);
    // The owned work itself is still in the raw scored pool (the filter removes
    // it later), followed by the Action matches.
    assert.deepEqual(
      candidates.map((candidate) => candidate.externalId),
      ['1001', '1008', '1005', '1007']
    );
    // Eta (900) and Delta (300) share the same cosine; the tiebreak is popularity.
    assert.ok(candidates[1].score > candidates[2].score);
    assert.equal(candidates[1].reason, 'Action');
  });

  it('descarta vectores vacíos y desempata por título con scores iguales', () => {
    own('Uno', { externalId: 1 });
    const fake = {
      vocabulary: ['Action'],
      idf: [1],
      items: [
        { id: 1, title: 'Uno', vector: { '0': 1 }, genres: [], popularity: 10, isAdult: false },
        { id: 2, title: 'Vacío', vector: {}, genres: [], popularity: 10, isAdult: false },
        { id: 3, title: 'Aaa', vector: { '0': 1 }, genres: [], popularity: 10, isAdult: false },
      ],
      byId: new Map(),
      byTitle: new Map(),
      maxPopularity: 10,
      maxLogPopularity: Math.log1p(10),
    };
    for (const item of fake.items) fake.byId.set(item.id, item);
    const candidates = scoreLocalCandidates(db, rows(), fake);
    assert.deepEqual(
      candidates.map((candidate) => candidate.externalId),
      ['3', '1']
    );
  });

  it('ignora pesos nulos o no finitos al sumar el perfil', () => {
    own('Uno', { externalId: 1 });
    const item = {
      id: 1,
      title: 'Uno',
      vector: { '0': 1, '1': 0, '2': 'abc', '3': Infinity },
      genres: [],
      popularity: 0,
    };
    const fake = {
      vocabulary: ['Action', 'Cero', 'NaN', 'Inf'],
      idf: [1, 1, 1, 1],
      items: [item],
      byId: new Map([[1, item]]),
      byTitle: new Map([['uno', item]]),
      maxPopularity: 0,
      maxLogPopularity: 0,
    };
    const vector = buildLocalTasteVector(db, rows(), fake);
    assert.deepEqual(Object.keys(vector), ['0']);
  });

  it('sin popularidad el score es solo el coseno', () => {
    own('Uno', { externalId: 1 });
    const item = { id: 1, title: 'Uno', vector: { '0': 1 }, genres: [], popularity: 0 };
    const fake = {
      vocabulary: ['Action'],
      idf: [1],
      items: [item],
      byId: new Map([[1, item]]),
      byTitle: new Map([['uno', item]]),
      maxPopularity: 0,
      maxLogPopularity: 0,
    };
    const candidates = scoreLocalCandidates(db, rows(), fake);
    assert.equal(candidates[0].score, 1);
  });

  it('trata cantidades no numéricas como 1 y entradas nulas como 0', () => {
    const vector = buildLocalTasteVector(
      db,
      [{ quantity: 'x', title: 'Action Story' }, null],
      dataset
    );
    assert.ok(vector['0'] > 0);
  });
});

describe('services/local-recommendations: getLocalRecommendations y filtros', () => {
  let dir;
  let db;
  let profile;

  beforeEach(() => {
    resetLocalDatasetCache();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcfilter-'));
    db = openDb(dir);
    profile = createProfile(db, 'yo');
  });

  afterEach(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function own(name, { externalId = null, quantity = 1 } = {}) {
    const manga = createManga(db, { name });
    upsertEntry(db, { mangaId: manga.id, profileId: profile.id, quantity });
    if (externalId != null) upsertRef(db, { mangaId: manga.id, provider: 'anilist', externalId });
    return manga;
  }

  const options = (extra = {}) => ({ datasetDir: FIXTURE_DIR, now: NOW, ...extra });

  it('devuelve respuesta con provider/source e items sin repetir lo owned', () => {
    own('Mi Alpha', { externalId: 1001 });
    const res = getLocalRecommendations(db, profile.id, options({ limit: 10 }));
    assert.equal(res.provider, 'anilist');
    assert.equal(res.source, 'dataset');
    assert.equal(res.isConfident, true);
    assert.deepEqual(res.items.map((item) => item.externalId), ['1008', '1005', '1007']);
    assert.ok(res.items.every((item) => item.title !== 'Alpha'));
  });

  it('filtra descartados y ya vistos dentro del TTL', () => {
    own('Mi Alpha', { externalId: 1001 });
    dismiss(db, profile.id, 'anilist', 1008);
    markSeen(db, profile.id, 'anilist', 1005, iso(5));
    const res = getLocalRecommendations(db, profile.id, options({ limit: 10 }));
    assert.deepEqual(res.items.map((item) => item.externalId), ['1007']);
  });

  it('una vista fuera del TTL vuelve a aparecer', () => {
    own('Mi Alpha', { externalId: 1001 });
    markSeen(db, profile.id, 'anilist', 1005, iso(40));
    const res = getLocalRecommendations(db, profile.id, options({ limit: 10 }));
    assert.ok(res.items.some((item) => item.externalId === '1005'));
  });

  it('marca las entregadas como vistas', () => {
    own('Mi Alpha', { externalId: 1001 });
    const first = getLocalRecommendations(db, profile.id, options({ limit: 1 }));
    assert.equal(first.items.length, 1);
    const second = getLocalRecommendations(db, profile.id, options({ limit: 1 }));
    assert.notEqual(second.items[0].externalId, first.items[0].externalId);
  });

  it('aplica el filtro +18 según includeAdult', () => {
    own('Beta', { externalId: 1002 });
    const withoutAdult = getLocalRecommendations(db, profile.id, options({ limit: 10 }));
    assert.ok(!withoutAdult.items.some((item) => item.externalId === '1004'));
    const withAdult = getLocalRecommendations(db, profile.id, options({ limit: 10, includeAdult: true }));
    assert.ok(withAdult.items.some((item) => item.externalId === '1004'));
  });

  it('devuelve null sin dataset, sin señal o con perfil vacío', () => {
    own('Mi Alpha', { externalId: 1001 });
    const missing = fs.mkdtempSync(path.join(os.tmpdir(), 'mcmissing-'));
    assert.equal(getLocalRecommendations(db, profile.id, options({ datasetDir: missing })), null);
    fs.rmSync(missing, { recursive: true, force: true });

    const empty = createProfile(db, 'vacio');
    assert.equal(getLocalRecommendations(db, empty.id, options()), null);
  });

  it('limita el resultado a limit', () => {
    own('Mi Alpha', { externalId: 1001 });
    const res = getLocalRecommendations(db, profile.id, options({ limit: 1 }));
    assert.equal(res.items.length, 1);
    assert.equal(res.limit, 1);
    assert.equal(res.exhausted, false);
  });
});
