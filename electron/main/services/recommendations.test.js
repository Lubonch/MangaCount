import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../db/client.js';
import { createManga } from '../db/repositories/mangas.js';
import { createProfile } from '../db/repositories/profiles.js';
import { upsertEntry, listEntries } from '../db/repositories/entries.js';
import { upsertRef, getRef } from '../db/repositories/manga-external-refs.js';
import { publishers } from '../db/repositories/catalogs.js';
import { dismiss } from '../db/repositories/recommendation-feedback.js';
import {
  clampLimit,
  getProfileRecommendations,
  getRecommendations,
  normalizeRecommendationSource,
} from './recommendations.js';
import { inferUserCountry } from '../../../shared/recommendations/countryInference.js';
import { handlers } from '../ipc/handlers.js';

describe('services/recommendations', () => {
  let dir;
  let db;
  const ctx = () => ({ db });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrec-'));
    db = openDb(dir);
  });

  afterEach(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('clamp de limit 1-10 como el controller', () => {
    assert.equal(clampLimit(0), 1);
    assert.equal(clampLimit(99), 10);
    assert.equal(clampLimit(5), 5);
    assert.equal(clampLimit(), 10);
  });

  it('perfil vacío: sin confianza y sin items (fallback local)', async () => {
    const profile = createProfile(db, 'nuevo');
    const res = await handlers['recommendation:get'](ctx(), { profileId: profile.id, limit: 10 });
    assert.equal(res.isConfident, false);
    assert.deepEqual(res.items, []);
    assert.equal(res.limit, 10);
  });

  it('colección Ivrea: mercado Argentina, sin owned ni fuera de mercado', async () => {
    const profile = createProfile(db, 'yo');
    // Ivrea -> Argentina. Take a catalog title as owned.
    const { default: catalog } = await import('../../../shared/recommendations/catalog.json', {
      with: { type: 'json' },
    });
    const owned = catalog.find((c) => c.publisher === 'Ivrea');
    assert.ok(owned, 'el catálogo necesita un título Ivrea');
    const ivrea = publishers.create(db, 'Ivrea');
    const manga = createManga(db, { name: owned.title, volumes: 5, publisherId: ivrea.id });
    upsertEntry(db, { mangaId: manga.id, profileId: profile.id, quantity: 5 });
    const res = await getRecommendations(db, profile.id, 10);
    assert.equal(res.inferredCountry, 'Argentina');
    assert.equal(res.provider, 'local');
    assert.ok(res.items.length > 0 && res.items.length <= 10);
    for (const item of res.items) {
      assert.equal(item.publisherCountry, 'Argentina');
      assert.notEqual(item.title.toLowerCase(), owned.title.toLowerCase());
    }
  });

  async function seedArgentina() {
    const profile = createProfile(db, 'yo');
    const { default: catalog } = await import('../../../shared/recommendations/catalog.json', {
      with: { type: 'json' },
    });
    const owned = catalog.find((c) => c.publisher === 'Ivrea');
    const ivrea = publishers.create(db, 'Ivrea');
    const manga = createManga(db, { name: owned.title, volumes: 5, publisherId: ivrea.id });
    upsertEntry(db, { mangaId: manga.id, profileId: profile.id, quantity: 5 });
    return profile;
  }

  it('reranking: usa el resultado del provider cuando devuelve items', async () => {
    const profile = await seedArgentina();
    const res = await getRecommendations(db, profile.id, 10, {
      providers: [{ name: 'fake', rerank: async () => [{ title: 'reranked' }] }],
    });
    assert.equal(res.provider, 'fake');
    assert.deepEqual(
      res.items.map((i) => i.title),
      ['reranked']
    );
  });

  it('reranking: provider que falla, devuelve vacío o no-array -> fallback local', async () => {
    const profile = await seedArgentina();
    const boom = {
      name: 'boom',
      rerank: async () => {
        throw new Error('boom');
      },
    };
    const empty = { name: 'empty', rerank: async () => [] };
    const notArray = { name: 'na', rerank: async () => 'nope' };
    const res = await getRecommendations(db, profile.id, 10, {
      providers: [boom, empty, notArray],
    });
    assert.equal(res.provider, 'local');
    assert.ok(res.items.length > 0);
  });

  it('valida profileId', async () => {
    await assert.rejects(handlers['recommendation:get'](ctx(), { profileId: 0 }), /profileId inválido/);
  });

  it('la respuesta incluye inference (breakdown) y blockedByImportCount', async () => {
    const profile = createProfile(db, 'yo');
    const { default: catalog } = await import('../../../shared/recommendations/catalog.json', {
      with: { type: 'json' },
    });
    const owned = catalog.find((c) => c.publisher === 'Ivrea');
    const ivrea = publishers.create(db, 'Ivrea');
    const manga = createManga(db, { name: owned.title, volumes: 5, publisherId: ivrea.id });
    upsertEntry(db, { mangaId: manga.id, profileId: profile.id, quantity: 5 });

    const res = await getRecommendations(db, profile.id, 10);
    assert.ok(res.inference, 'la respuesta debe incluir inference');
    assert.ok(Array.isArray(res.inference.breakdown));
    assert.equal(typeof res.blockedByImportCount, 'number');
  });

  it('alias de editorial: "ovni" cuenta como Argentina', async () => {
    const { default: publisherCountries } = await import(
      '../../../shared/recommendations/publisher-countries.json',
      { with: { type: 'json' } }
    );
    const entries = [{ quantity: 3, manga: { publisher: { name: 'ovni' } } }];
    const inference = inferUserCountry(entries, publisherCountries);
    assert.equal(inference.country, 'Argentina');
    assert.equal(inference.isConfident, true);
  });

  it('mercado confiable sin títulos en catálogo → items vacíos (fallback local)', async () => {
    const profile = createProfile(db, 'yo');
    const yen = publishers.create(db, 'Yen Press');
    const manga = createManga(db, { name: 'Serie Yen', volumes: 1, publisherId: yen.id });
    upsertEntry(db, { mangaId: manga.id, profileId: profile.id, quantity: 1 });

    const res = await getRecommendations(db, profile.id, 10);
    assert.equal(res.inferredCountry, 'United States');
    assert.equal(res.isConfident, true);
    assert.deepEqual(res.items, []);
  });
});

describe('recommendation:get con AniList', () => {
  let dir;
  let db;
  let realFetch;
  let profile;
  const ctx = () => ({ db, dataDir: dir });

  const graphResponse = (nodes) => ({
    ok: true,
    status: 200,
    json: async () => ({ data: { Media: { recommendations: { nodes } } } }),
  });

  const node = (id, rating, title) => ({
    rating,
    mediaRecommendation: {
      id,
      title: { romaji: title },
      genres: [],
      tags: [],
      volumes: null,
      coverImage: { large: `https://img/${id}.jpg` },
      isAdult: false,
    },
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrech-'));
    db = openDb(dir);
    realFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function seed(name, externalId) {
    const manga = createManga(db, { name });
    upsertEntry(db, { mangaId: manga.id, profileId: profile.id, quantity: 1 });
    upsertRef(db, { mangaId: manga.id, provider: 'anilist', externalId });
    return manga;
  }

  it('habilitado y con semillas → provider anilist', async () => {
    profile = createProfile(db, 'anilist');
    seed('Alfa', 100);
    globalThis.fetch = async () => graphResponse([node(1, 9, 'Uno'), node(2, 5, 'Dos')]);
    const res = await handlers['recommendation:get'](ctx(), { profileId: profile.id, limit: 10 });
    assert.equal(res.provider, 'anilist');
    assert.deepEqual(res.items.map((i) => i.externalId), ['1', '2']);
  });

  it('AniList caído → motor local (provider local)', async () => {
    profile = createProfile(db, 'caido');
    seed('Alfa', 100);
    globalThis.fetch = async () => {
      throw new Error('sin red');
    };
    const res = await handlers['recommendation:get'](ctx(), { profileId: profile.id, limit: 10 });
    assert.equal(res.provider, 'local');
  });

  it('dismiss persiste y la próxima get lo excluye', async () => {
    profile = createProfile(db, 'descartar');
    seed('Alfa', 100);
    globalThis.fetch = async () => graphResponse([node(1, 9, 'Uno'), node(2, 5, 'Dos')]);
    assert.deepEqual(
      handlers['recommendation:dismiss'](ctx(), { profileId: profile.id, provider: 'anilist', externalId: 1 }),
      { ok: true }
    );
    const res = await handlers['recommendation:get'](ctx(), { profileId: profile.id, limit: 10 });
    assert.deepEqual(res.items.map((i) => i.externalId), ['2']);
  });

  it('own con mangaId vincula y asegura el Entry; sin mangaId crea el manga', () => {
    profile = createProfile(db, 'own');
    const existing = createManga(db, { name: 'Existente' });

    const linked = handlers['recommendation:own'](ctx(), {
      profileId: profile.id,
      provider: 'anilist',
      externalId: 42,
      mangaId: existing.id,
    });
    assert.equal(linked.id, existing.id);
    assert.equal(getRef(db, existing.id, 'anilist').externalId, '42');
    assert.ok(listEntries(db, profile.id).some((e) => e.mangaId === existing.id));

    const created = handlers['recommendation:own'](ctx(), {
      profileId: profile.id,
      provider: 'anilist',
      externalId: 43,
      title: 'Nombre del usuario',
    });
    assert.equal(created.name, 'Nombre del usuario');
    assert.equal(getRef(db, created.id, 'anilist').externalId, '43');
    assert.ok(listEntries(db, profile.id).some((e) => e.mangaId === created.id));
  });

  it('config get/set con validaciones', () => {
    assert.deepEqual(handlers['recommendation:config-get'](ctx()), {
      enabled: true,
      limit: 10,
      seenTtlDays: 30,
      source: 'auto',
    });
    assert.deepEqual(
      handlers['recommendation:config-set'](ctx(), {
        enabled: false,
        limit: 5,
        seenTtlDays: 90,
        source: 'local',
      }),
      { enabled: false, limit: 5, seenTtlDays: 90, source: 'local' }
    );
    // Unknown source normalises to `auto` (UI/i18n lands in a later phase).
    assert.equal(
      handlers['recommendation:config-set'](ctx(), { source: 'nope' }).source,
      'auto'
    );
    assert.throws(() => handlers['recommendation:config-set'](ctx(), { limit: 0 }), /entre 1 y 25/);
    assert.throws(() => handlers['recommendation:config-set'](ctx(), { seenTtlDays: 0 }), /entre 1 y 365/);
    assert.throws(() => handlers['recommendation:config-set'](ctx(), { limit: 30 }), /entre 1 y 25/);
  });

  it('dismiss/own validan profileId y externalId', () => {
    const p = createProfile(db, 'validaciones');
    assert.throws(
      () => handlers['recommendation:dismiss'](ctx(), { profileId: 0, externalId: 1 }),
      /profileId inválido/
    );
    assert.throws(
      () => handlers['recommendation:dismiss'](ctx(), { profileId: p.id, externalId: '' }),
      /identificador/
    );
    assert.throws(
      () => handlers['recommendation:own'](ctx(), { profileId: p.id, externalId: 1, title: '  ' }),
      /nombre para el manga/
    );
    assert.throws(
      () => handlers['recommendation:own'](ctx(), { profileId: p.id, externalId: 1, mangaId: 9999 }),
      /mangaId inválido/
    );
  });
});

describe('recommendation orchestration (dataset -> AniList -> catalog)', () => {
  let dir;
  let db;
  let realFetch;
  const FIXTURE_DIR = path.join(
    path.dirname(new URL(import.meta.url).pathname),
    '__fixtures__',
    'recommendation-dataset'
  );

  const graphResponse = (nodes) => ({
    ok: true,
    status: 200,
    json: async () => ({ data: { Media: { recommendations: { nodes } } } }),
  });

  const node = (id, rating, title) => ({
    rating,
    mediaRecommendation: {
      id,
      title: { romaji: title },
      genres: [],
      tags: [],
      volumes: null,
      coverImage: { large: `https://img/${id}.jpg` },
      isAdult: false,
    },
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcorch-'));
    db = openDb(dir);
    realFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function own(profileId, name, { externalId = null, publisherId = null, quantity = 1 } = {}) {
    const manga = createManga(db, { name, publisherId });
    upsertEntry(db, { mangaId: manga.id, profileId, quantity });
    if (externalId != null) upsertRef(db, { mangaId: manga.id, provider: 'anilist', externalId });
    return manga;
  }

  const options = (extra = {}) => ({
    datasetDir: FIXTURE_DIR,
    now: new Date('2026-06-01T00:00:00Z'),
    ...extra,
  });

  it('auto prefiere el dataset y no toca la red si alcanza', async () => {
    const profile = createProfile(db, 'dataset');
    own(profile.id, 'Mi Alpha', { externalId: 1001 });
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return graphResponse([]);
    };
    const res = await getProfileRecommendations(db, profile.id, 3, options());
    assert.equal(calls, 0);
    assert.equal(res.provider, 'anilist');
    assert.equal(res.source, 'dataset');
    assert.deepEqual(res.items.map((item) => item.externalId), ['1008', '1005', '1007']);
  });

  it('auto completa con AniList y deduplica por id', async () => {
    const profile = createProfile(db, 'fill');
    own(profile.id, 'Mi Alpha', { externalId: 1001 });
    globalThis.fetch = async () => graphResponse([node(1008, 9, 'Eta'), node(2000, 5, 'Nueva')]);
    const res = await getProfileRecommendations(db, profile.id, 5, options());
    assert.equal(res.source, 'dataset+anilist');
    assert.deepEqual(
      res.items.map((item) => item.externalId),
      ['1008', '1005', '1007', '2000']
    );
  });

  it('auto cae a AniList cuando el dataset falta o está corrupto', async () => {
    const profile = createProfile(db, 'sin-dataset');
    own(profile.id, 'Alfa', { externalId: 500 });
    const missing = fs.mkdtempSync(path.join(os.tmpdir(), 'mcnodataset-'));
    globalThis.fetch = async () => graphResponse([node(1, 9, 'Uno')]);
    const res = await getProfileRecommendations(
      db,
      profile.id,
      5,
      options({ datasetDir: missing })
    );
    assert.equal(res.provider, 'anilist');
    assert.equal(res.source, 'anilist');
    assert.deepEqual(res.items.map((item) => item.externalId), ['1']);
    fs.rmSync(missing, { recursive: true, force: true });
  });

  it('source local usa solo el dataset y no consulta AniList', async () => {
    const profile = createProfile(db, 'local');
    own(profile.id, 'Mi Alpha', { externalId: 1001 });
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return graphResponse([node(1, 9, 'Uno')]);
    };
    const res = await getProfileRecommendations(db, profile.id, 10, options({ source: 'local' }));
    assert.equal(calls, 0);
    assert.equal(res.source, 'dataset');
    assert.ok(res.items.length > 0);
  });

  it('source anilist ignora el dataset y usa el grafo', async () => {
    const profile = createProfile(db, 'forzado');
    own(profile.id, 'Mi Alpha', { externalId: 1001 });
    globalThis.fetch = async () => graphResponse([node(2000, 9, 'Solo AniList')]);
    const res = await getProfileRecommendations(db, profile.id, 5, options({ source: 'anilist' }));
    assert.equal(res.source, 'anilist');
    assert.deepEqual(res.items.map((item) => item.externalId), ['2000']);
  });

  it('source anilist cae al catálogo si la red falla', async () => {
    const profile = createProfile(db, 'caido');
    own(profile.id, 'Alfa', { externalId: 500 });
    globalThis.fetch = async () => {
      throw new Error('sin red');
    };
    const res = await getProfileRecommendations(db, profile.id, 5, options({ source: 'anilist' }));
    assert.equal(res.provider, 'local');
    assert.equal(res.source, 'local');
    assert.equal(res.isConfident, false);
  });

  it('enabled=false saltea AniList en auto', async () => {
    const profile = createProfile(db, 'off');
    own(profile.id, 'Mi Alpha', { externalId: 1001 });
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return graphResponse([node(1, 9, 'Uno')]);
    };
    const res = await getProfileRecommendations(db, profile.id, 5, options({ enabled: false }));
    assert.equal(calls, 0);
    assert.equal(res.source, 'dataset');
  });

  it('completa con el catálogo local cuando no hay fuentes externas', async () => {
    const profile = createProfile(db, 'catalogo');
    const { default: catalog } = await import('../../../shared/recommendations/catalog.json', {
      with: { type: 'json' },
    });
    const owned = catalog.find((c) => c.publisher === 'Ivrea');
    const ivrea = publishers.create(db, 'Ivrea');
    own(profile.id, owned.title, { publisherId: ivrea.id, quantity: 5 });
    const missing = fs.mkdtempSync(path.join(os.tmpdir(), 'mconlycatalog-'));
    const res = await getProfileRecommendations(
      db,
      profile.id,
      5,
      options({ datasetDir: missing, source: 'local' })
    );
    assert.equal(res.provider, 'local');
    assert.equal(res.source, 'local');
    assert.equal(res.inferredCountry, 'Argentina');
    assert.ok(res.items.length > 0);
    assert.ok(res.blockedByImportCount >= 0);
    // Contract regression guard: catalog items must keep the fields the modal
    // uses as React key and metadata (id/publisher/publisherCountry/format).
    for (const item of res.items) {
      assert.ok(item.id, 'catalog item needs an id (keyOf fallback)');
      assert.ok(item.publisher, 'catalog item needs publisher');
      assert.ok(item.publisherCountry, 'catalog item needs publisherCountry');
      assert.ok(item.format, 'catalog item needs format');
      assert.ok(item.demographic, 'catalog item needs demographic');
    }
    fs.rmSync(missing, { recursive: true, force: true });
  });

  it('un solo pase de filtros excluye descartados y los marca vistos', async () => {
    const profile = createProfile(db, 'filtros');
    own(profile.id, 'Mi Alpha', { externalId: 1001 });
    dismiss(db, profile.id, 'anilist', 1008);
    const first = await getProfileRecommendations(db, profile.id, 10, options({ source: 'local' }));
    assert.deepEqual(first.items.map((item) => item.externalId), ['1005', '1007']);
    const second = await getProfileRecommendations(db, profile.id, 10, options({ source: 'local' }));
    assert.deepEqual(second.items, []);
  });

  it('valida profileId y normaliza sources desconocidas', async () => {
    await assert.rejects(
      getProfileRecommendations(db, 0, 5, options()),
      /profileId inválido/
    );
    assert.equal(normalizeRecommendationSource('nope'), 'auto');
    assert.equal(normalizeRecommendationSource('local'), 'local');
  });
});
