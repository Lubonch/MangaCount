import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  AvailabilityValidationError,
  DATASET_FILENAME,
  MANIFEST_FILENAME,
  availabilityKey,
  collectArtifactErrors,
  collectAvailabilityErrors,
  normalizeArtifactDocument,
  normalizeAvailabilityDocument,
} from '../../../shared/availability/validate.js';
import {
  DEFAULT_AVAILABILITY_DIR,
  NEGATIVE_CACHE_TTL_MS,
  attachAvailability,
  loadAvailability,
  lookupAvailability,
  resetAvailabilityCache,
} from './availability.js';
import {
  UNMATCHED_REPORT_FILENAME,
  buildAvailability,
  buildUnmatchedReport,
  classifyAvailabilityItem,
  gzipDeterministic,
  loadRecommendationUniverse,
  main,
  parseArgs,
  serializeDataset,
  sha256,
  sourcesOf,
} from '../../../tools/availability/build_availability.js';
import { getProfileRecommendations } from './recommendations.js';
import { openDb } from '../db/client.js';
import { createProfile } from '../db/repositories/profiles.js';
import { createManga } from '../db/repositories/mangas.js';
import { upsertEntry } from '../db/repositories/entries.js';
import { publishers } from '../db/repositories/catalogs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DIR = path.join(__dirname, '__fixtures__', 'availability');
const GENERATED_AT = '2026-12-05T00:00:00Z';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mcavail-'));
}

function writeSource(doc) {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'manual.json'), JSON.stringify(doc));
  return path.join(dir, 'manual.json');
}

function buildTo(
  doc,
  { generatedAt = GENERATED_AT, outDir = tempDir(), datasetPath, catalogPath, reportPath } = {}
) {
  const inputPath = typeof doc === 'string' ? doc : writeSource(doc);
  buildAvailability({ inputPath, outDir, generatedAt, datasetPath, catalogPath, reportPath });
  return outDir;
}

function writeUniverse({ dataset = [], catalog = [] } = {}) {
  const dir = tempDir();
  const datasetPath = path.join(dir, 'dataset.json');
  const catalogPath = path.join(dir, 'catalog.json');
  fs.writeFileSync(datasetPath, JSON.stringify({ items: dataset }));
  fs.writeFileSync(catalogPath, JSON.stringify(catalog));
  return { datasetPath, catalogPath };
}

function readReport(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, UNMATCHED_REPORT_FILENAME), 'utf8'));
}

function demoDoc() {
  return JSON.parse(fs.readFileSync(path.join(DEMO_DIR, 'manual.json'), 'utf8'));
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

function readManifest(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_FILENAME), 'utf8'));
}

function writeManifest(dir, manifest) {
  fs.writeFileSync(path.join(dir, MANIFEST_FILENAME), JSON.stringify(manifest));
}

function readPayload(dir) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, DATASET_FILENAME))).toString('utf8'));
}

function rewritePayload(dir, payload) {
  const bytes = gzipDeterministic(JSON.stringify(payload));
  fs.writeFileSync(path.join(dir, DATASET_FILENAME), bytes);
  const manifest = readManifest(dir);
  manifest.bytes = bytes.length;
  manifest.sha256 = sha256(bytes);
  writeManifest(dir, manifest);
}

describe('tools/availability: builder', () => {
  it('es determinístico con --generated-at (bytes y sha256 estables)', () => {
    const doc = demoDoc();
    const first = buildTo(doc);
    const second = buildTo(doc);
    const bytesA = fs.readFileSync(path.join(first, DATASET_FILENAME));
    const bytesB = fs.readFileSync(path.join(second, DATASET_FILENAME));
    assert.deepEqual(bytesA, bytesB);
    const manifestA = readManifest(first);
    const manifestB = readManifest(second);
    assert.equal(manifestA.sha256, manifestB.sha256);
    assert.equal(manifestA.sha256, sha256(bytesA));
    assert.equal(manifestA.count, 3);
    assert.equal(manifestA.bytes, bytesA.length);
    assert.equal(manifestA.generatedAt, GENERATED_AT);
    assert.equal(manifestA.schemaVersion, 1);
    assert.equal(manifestA.version, 1);
    assert.deepEqual(manifestA.sources, ['manual']);
  });

  it('un generatedAt distinto cambia el payload y el sha', () => {
    const doc = demoDoc();
    const first = readManifest(buildTo(doc, { generatedAt: '2026-12-05T00:00:00Z' }));
    const second = readManifest(buildTo(doc, { generatedAt: '2026-12-06T00:00:00Z' }));
    assert.notEqual(first.sha256, second.sha256);
    assert.equal(second.generatedAt, '2026-12-06T00:00:00Z');
  });

  it('emite el payload con version, generatedAt, sources e items ordenados', () => {
    const doc = validDoc([
      validItem({ title: 'Zeta', editorial: 'Ivrea' }),
      validItem({ title: 'Alpha', editorial: 'Panini' }),
      validItem({ title: 'Alpha', editorial: 'Ivrea' }),
    ]);
    const payload = readPayload(buildTo(doc));
    assert.equal(payload.version, 1);
    assert.equal(payload.generatedAt, GENERATED_AT);
    assert.deepEqual(payload.sources, ['manual']);
    assert.deepEqual(
      payload.items.map((item) => `${item.editorial}/${item.title}`),
      ['Ivrea/Alpha', 'Panini/Alpha', 'Ivrea/Zeta']
    );
    for (const item of payload.items) {
      assert.equal(item.source, 'manual');
      assert.equal(item.externalId, `manual:${availabilityKey(item.title, item.editorial).replace('\u0000', '|')}`);
      assert.equal(item.normalizedTitle, item.title.toLowerCase());
    }
  });

  it('conserva source/externalId explícitos y puede invertir el orden del input sin cambiar el artefacto', () => {
    const items = [
      validItem({ title: 'Pluto', source: 'ovni', externalId: 'explicit-1', available: false }),
      validItem({ title: 'Monster' }),
    ];
    const forward = fs.readFileSync(path.join(buildTo(validDoc(items)), DATASET_FILENAME));
    const backward = fs.readFileSync(path.join(buildTo(validDoc([...items].reverse())), DATASET_FILENAME));
    assert.deepEqual(forward, backward);
    const payload = readPayload(buildTo(validDoc(items)));
    const pluto = payload.items.find((item) => item.title === 'Pluto');
    assert.equal(pluto.source, 'ovni');
    assert.equal(pluto.externalId, 'explicit-1');
    assert.equal(pluto.available, false);
  });

  it('rechaza un input inválido sin escribir el artefacto', () => {
    const outDir = tempDir();
    assert.throws(
      () => buildTo({ version: 1, items: [{ title: 'sin editorial' }] }, { outDir }),
      AvailabilityValidationError
    );
    assert.equal(fs.existsSync(path.join(outDir, DATASET_FILENAME)), false);
    assert.equal(fs.existsSync(path.join(outDir, MANIFEST_FILENAME)), false);
  });

  it('rechaza un generatedAt inválido', () => {
    const inputPath = writeSource(validDoc());
    assert.throws(
      () => buildAvailability({ inputPath, outDir: tempDir(), generatedAt: 'ayer' }),
      /generated-at inválido/
    );
  });

  it('sourcesOf siempre incluye la fuente manual', () => {
    assert.deepEqual(sourcesOf([]), ['manual']);
    assert.deepEqual(sourcesOf([{ source: 'ovni' }]), ['manual', 'ovni']);
    assert.equal(serializeDataset({ generatedAt: GENERATED_AT, items: [] }).includes('"sources":["manual"]'), true);
  });

  it('parseArgs acepta las opciones y rechaza las desconocidas', () => {
    assert.deepEqual(parseArgs([]), {});
    assert.deepEqual(parseArgs(['--generated-at', GENERATED_AT]), { generatedAt: GENERATED_AT });
    assert.ok(parseArgs(['--input', 'x.json']).inputPath.endsWith('x.json'));
    assert.ok(parseArgs(['--out-dir', 'out']).outDir.endsWith('out'));
    assert.ok(parseArgs(['--dataset', 'd.json']).datasetPath.endsWith('d.json'));
    assert.ok(parseArgs(['--catalog', 'c.json']).catalogPath.endsWith('c.json'));
    assert.ok(parseArgs(['--report-path', 'r.json']).reportPath.endsWith('r.json'));
    assert.deepEqual(parseArgs(['--help']), { help: true });
    assert.throws(() => parseArgs(['--bogus']), /argumento desconocido/);
  });

  it('main imprime la ayuda y escribe el artefacto', () => {
    const lines = [];
    const original = console.log;
    console.log = (...args) => lines.push(args.join(' '));
    try {
      main(['--help']);
      const outDir = tempDir();
      const inputPath = writeSource(validDoc([validItem()]));
      main(['--input', inputPath, '--out-dir', outDir, '--generated-at', GENERATED_AT]);
      assert.ok(fs.existsSync(path.join(outDir, DATASET_FILENAME)));
      assert.ok(fs.existsSync(path.join(outDir, MANIFEST_FILENAME)));
      assert.ok(fs.existsSync(path.join(outDir, UNMATCHED_REPORT_FILENAME)));
      assert.ok(lines.some((line) => line.startsWith('Uso:')));
      assert.ok(lines.some((line) => line.includes('OK: 1 ítem(s)')));
      assert.ok(lines.some((line) => line.includes('sin match')));
    } finally {
      console.log = original;
    }
  });
});

describe('tools/availability: reporte de no-matcheados', () => {
  const universeFixture = () =>
    writeUniverse({
      dataset: [
        { id: 1, title: 'Monster', titles: ['Monster'] },
        { id: 2, title: 'Chainsaw Man', titles: ['Chainsaw Man', 'CSM'] },
      ],
      catalog: [
        { title: 'Monster', publisher: 'Ivrea' },
        { title: 'Monster Tribute', publisher: 'Ivrea' },
        { title: 'Pluto', publisher: 'Panini' },
      ],
    });

  it('clasifica match, publisher-mismatch, publisher-unknown y no-title', () => {
    const { datasetPath, catalogPath } = universeFixture();
    const universe = loadRecommendationUniverse({ datasetPath, catalogPath });
    assert.equal(universe.datasetCount, 2);
    assert.equal(universe.catalogCount, 3);
    assert.equal(classifyAvailabilityItem({ title: 'Monster', editorial: 'Ivrea' }, universe), null);
    assert.deepEqual(classifyAvailabilityItem({ title: 'Monster', editorial: 'Panini' }, universe), {
      reason: 'publisher-mismatch',
      knownPublishers: ['Ivrea'],
    });
    assert.deepEqual(
      classifyAvailabilityItem({ title: 'Chainsaw Man', editorial: 'Ivrea' }, universe),
      { reason: 'publisher-unknown' }
    );
    assert.deepEqual(classifyAvailabilityItem({ title: 'CSM', editorial: 'Ivrea' }, universe), {
      reason: 'publisher-unknown',
    });
    assert.deepEqual(classifyAvailabilityItem({ title: 'Zeta', editorial: 'Ivrea' }, universe), {
      reason: 'no-title',
    });
  });

  it('emite el reporte con las entradas sin match y omite las que matchean', () => {
    const { datasetPath, catalogPath } = universeFixture();
    const doc = validDoc([
      validItem({ title: 'Monster', editorial: 'Ivrea' }),
      validItem({ title: 'Pluto', editorial: 'Panini' }),
      validItem({ title: 'Monster', editorial: 'Panini', externalId: 'monster-panini' }),
      validItem({ title: 'Chainsaw Man', editorial: 'Ivrea' }),
      validItem({ title: 'Zeta', editorial: 'Ivrea', url: 'https://example.com/zeta' }),
    ]);
    const outDir = buildTo(doc, { datasetPath, catalogPath });
    const report = readReport(outDir);

    assert.equal(report.version, 1);
    assert.equal(report.generatedAt, GENERATED_AT);
    assert.equal(report.count, 3);
    assert.deepEqual(report.universe, {
      dataset: { path: 'dataset.json', count: 2 },
      catalog: { path: 'catalog.json', count: 3 },
    });
    assert.deepEqual(
      report.items.map((item) => [item.title, item.editorial, item.reason]),
      [
        ['Chainsaw Man', 'Ivrea', 'publisher-unknown'],
        ['Monster', 'Panini', 'publisher-mismatch'],
        ['Zeta', 'Ivrea', 'no-title'],
      ]
    );
    const mismatch = report.items.find((item) => item.reason === 'publisher-mismatch');
    assert.deepEqual(mismatch.knownPublishers, ['Ivrea']);
    const noTitle = report.items.find((item) => item.reason === 'no-title');
    assert.equal(noTitle.url, 'https://example.com/zeta');
    assert.ok(report.items.every((item) => item.source === 'manual' && item.externalId));

    for (const matched of ['Monster', 'Pluto']) {
      const matchedPublisher = matched === 'Monster' ? 'Ivrea' : 'Panini';
      assert.ok(
        !report.items.some((item) => item.title === matched && item.editorial === matchedPublisher),
        `${matched}/${matchedPublisher} no debería aparecer`
      );
    }
  });

  it('con la fuente vacía emite un reporte vacío y consistente', () => {
    const { datasetPath, catalogPath } = universeFixture();
    const outDir = buildTo({ version: 1, items: [] }, { datasetPath, catalogPath });
    const report = readReport(outDir);
    assert.equal(report.version, 1);
    assert.equal(report.generatedAt, GENERATED_AT);
    assert.equal(report.count, 0);
    assert.deepEqual(report.items, []);
    assert.deepEqual(report.universe, {
      dataset: { path: 'dataset.json', count: 2 },
      catalog: { path: 'catalog.json', count: 3 },
    });
  });

  it('es determinístico con el mismo --generated-at', () => {
    const { datasetPath, catalogPath } = universeFixture();
    const doc = validDoc([
      validItem({ title: 'Monster', editorial: 'Ivrea' }),
      validItem({ title: 'Zeta', editorial: 'Ivrea' }),
    ]);
    const first = buildTo(doc, { datasetPath, catalogPath });
    const second = buildTo(doc, { datasetPath, catalogPath });
    const firstBytes = fs.readFileSync(path.join(first, UNMATCHED_REPORT_FILENAME));
    const secondBytes = fs.readFileSync(path.join(second, UNMATCHED_REPORT_FILENAME));
    assert.deepEqual(firstBytes, secondBytes);

    const other = buildTo(doc, {
      datasetPath,
      catalogPath,
      generatedAt: '2026-12-06T00:00:00Z',
    });
    assert.equal(readReport(other).generatedAt, '2026-12-06T00:00:00Z');
    assert.notDeepEqual(
      fs.readFileSync(path.join(other, UNMATCHED_REPORT_FILENAME)),
      firstBytes
    );
  });

  it('desduplica por externalId y por título+editorial antes de reportar', () => {
    const { datasetPath, catalogPath } = universeFixture();
    const outDir = buildTo(
      validDoc([
        validItem({ title: 'Zeta', editorial: 'Ivrea', fetchedAt: '2026-01-01T00:00:00Z' }),
        validItem({ title: 'Zeta', editorial: 'Ivrea', fetchedAt: '2026-12-01T00:00:00Z' }),
        validItem({
          title: 'Omega',
          editorial: 'Ivrea',
          externalId: 'same',
          fetchedAt: '2026-01-01T00:00:00Z',
        }),
        validItem({
          title: 'Omega Reeditado',
          editorial: 'Ivrea',
          externalId: 'same',
          fetchedAt: '2026-12-01T00:00:00Z',
        }),
      ]),
      { datasetPath, catalogPath }
    );
    const report = readReport(outDir);
    assert.equal(report.count, 2);
    const zeta = report.items.find((item) => item.title === 'Zeta');
    assert.equal(zeta.fetchedAt, '2026-12-01T00:00:00Z');
    assert.ok(!report.items.some((item) => item.title === 'Omega' && item.title !== 'Omega Reeditado'));
    assert.ok(report.items.some((item) => item.title === 'Omega Reeditado'));
  });

  it('permite elegir la ruta del reporte', () => {
    const { datasetPath, catalogPath } = universeFixture();
    const outDir = tempDir();
    const reportDir = tempDir();
    const reportPath = path.join(reportDir, 'custom-report.json');
    buildTo(validDoc([validItem({ title: 'Zeta', editorial: 'Ivrea' })]), {
      outDir,
      datasetPath,
      catalogPath,
      reportPath,
    });
    assert.ok(fs.existsSync(reportPath));
    assert.equal(fs.existsSync(path.join(outDir, UNMATCHED_REPORT_FILENAME)), false);
    assert.equal(JSON.parse(fs.readFileSync(reportPath, 'utf8')).count, 1);
  });

  it('falla con un universo de recomendaciones inválido', () => {
    const { datasetPath, catalogPath } = universeFixture();
    const badDataset = path.join(tempDir(), 'dataset.json');
    fs.writeFileSync(badDataset, JSON.stringify({}));
    assert.throws(
      () => loadRecommendationUniverse({ datasetPath: badDataset, catalogPath }),
      /dataset de recomendaciones inválido/
    );

    const badCatalog = path.join(tempDir(), 'catalog.json');
    fs.writeFileSync(badCatalog, JSON.stringify({}));
    assert.throws(
      () => loadRecommendationUniverse({ datasetPath, catalogPath: badCatalog }),
      /catálogo de recomendaciones inválido/
    );

    const inputPath = writeSource(validDoc([validItem()]));
    assert.throws(
      () =>
        buildAvailability({
          inputPath,
          outDir: tempDir(),
          generatedAt: GENERATED_AT,
          datasetPath: path.join(tempDir(), 'missing.json'),
          catalogPath,
        }),
      /ENOENT/
    );
  });

  it('el reporte no rompe el artefacto ni el join del runtime', () => {
    const { datasetPath, catalogPath } = universeFixture();
    const outDir = buildTo(
      validDoc([
        validItem({ title: 'Monster', editorial: 'Ivrea' }),
        validItem({ title: 'Zeta', editorial: 'Ivrea' }),
      ]),
      { datasetPath, catalogPath }
    );
    assert.equal(readReport(outDir).count, 1);

    resetAvailabilityCache();
    const index = loadAvailability({ availabilityDir: outDir });
    assert.ok(index);
    assert.equal(lookupAvailability({ title: 'Monster', publisher: 'Ivrea' }, index).available, true);
    // The artifact still carries every curated row; the report only flags that
    // Zeta cannot match a recommendation.
    assert.equal(lookupAvailability({ title: 'Zeta', publisher: 'Ivrea' }, index).available, true);
  });

  it('buildUnmatchedReport ordena de forma estable y cuenta', () => {
    const { datasetPath, catalogPath } = universeFixture();
    const universe = loadRecommendationUniverse({ datasetPath, catalogPath });
    const report = buildUnmatchedReport({
      items: [
        { ...validItem({ title: 'Zeta' }), source: 'manual', externalId: 'z', normalizedTitle: 'zeta' },
        { ...validItem({ title: 'Alpha' }), source: 'manual', externalId: 'a', normalizedTitle: 'alpha' },
        { ...validItem({ title: 'Monster' }), source: 'manual', externalId: 'm', normalizedTitle: 'monster' },
      ],
      universe,
      generatedAt: GENERATED_AT,
      datasetPath,
      catalogPath,
    });
    assert.equal(report.count, 2);
    assert.deepEqual(report.items.map((item) => item.title), ['Alpha', 'Zeta']);
  });
});

describe('shared/availability: contrato manual', () => {
  it('acepta un documento válido y deriva normalizedTitle y source', () => {
    const doc = normalizeAvailabilityDocument(validDoc([validItem()]));
    const item = doc.items[0];
    assert.equal(item.source, 'manual');
    assert.equal(item.normalizedTitle, 'monster');
    assert.equal(item.externalId, null);
    assert.equal(item.fetchedAt, '2026-12-04T00:00:00Z');
  });

  it('usa updatedAt como alias de fetchedAt cuando falta', () => {
    const doc = normalizeAvailabilityDocument(
      validDoc([{ editorial: 'Ivrea', title: 'Pluto', available: true, updatedAt: '2026-12-01T00:00:00Z' }])
    );
    assert.equal(doc.items[0].fetchedAt, '2026-12-01T00:00:00Z');
  });

  it('reporta todos los errores con rutas claras', () => {
    const errors = collectAvailabilityErrors({
      version: 2,
      updatedAt: 'ayer',
      items: [{ editorial: '', title: '', available: 'si', fetchedAt: '2026-12-04' }, 'no soy objeto'],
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

  it('rechaza opcionales y tipos inválidos', () => {
    const scenarios = [
      validItem({ url: '' }),
      validItem({ url: 'ftp://x' }),
      validItem({ url: 'no es url' }),
      validItem({ note: 5 }),
      validItem({ price: -1 }),
      validItem({ price: 'diez' }),
      validItem({ currency: 'ARSX' }),
      validItem({ source: '' }),
      validItem({ externalId: '  ' }),
      validItem({ updatedAt: 'ayer' }),
    ];
    for (const item of scenarios) {
      assert.ok(collectAvailabilityErrors(validDoc([item])).length > 0, JSON.stringify(item));
    }
    assert.deepEqual(collectAvailabilityErrors(null), ['documento: debe ser un objeto con version e items']);
    assert.ok(collectAvailabilityErrors({ version: 1, items: 'nope' }).includes('items: debe ser una lista'));
  });
});

describe('shared/availability: contrato del artefacto', () => {
  const artifactItem = (overrides = {}) => ({
    source: 'manual',
    externalId: 'manual:monster|ivrea',
    editorial: 'Ivrea',
    title: 'Monster',
    normalizedTitle: 'monster',
    available: true,
    fetchedAt: '2026-12-05T00:00:00Z',
    ...overrides,
  });
  const artifact = (items = [artifactItem()]) => ({
    version: 1,
    generatedAt: GENERATED_AT,
    sources: ['manual'],
    items,
  });

  it('acepta un artefacto válido', () => {
    const doc = normalizeArtifactDocument(artifact());
    assert.equal(doc.version, 1);
    assert.equal(doc.items.length, 1);
    assert.deepEqual(collectArtifactErrors(artifact()), []);
  });

  it('exige source, externalId y normalizedTitle en el artefacto', () => {
    const item = artifactItem();
    delete item.source;
    delete item.externalId;
    delete item.normalizedTitle;
    const errors = collectArtifactErrors(artifact([item]));
    assert.ok(errors.some((e) => e === 'items[0].source: requerido (texto no vacío)'));
    assert.ok(errors.some((e) => e === 'items[0].externalId: requerido (texto no vacío)'));
    assert.ok(errors.some((e) => e === 'items[0].normalizedTitle: requerido (texto)'));
  });

  it('rechaza normalizedTitle inconsistente, versión no soportada y campos desconocidos', () => {
    assert.ok(
      collectArtifactErrors(artifact([artifactItem({ normalizedTitle: 'otro' })])).some((e) =>
        e.includes('normalizedTitle: no coincide')
      )
    );
    assert.ok(collectArtifactErrors({ ...artifact(), version: 2 }).some((e) => e.startsWith('version:')));
    assert.ok(
      collectArtifactErrors(artifact([artifactItem({ extra: true })])).some((e) =>
        e.includes('campo desconocido en el artefacto')
      )
    );
    assert.ok(collectArtifactErrors({ ...artifact(), sources: [''] }).some((e) => e.startsWith('sources:')));
    assert.deepEqual(collectArtifactErrors(null), ['dataset: debe ser un objeto con version e items']);
  });

  it('rechaza items no-objeto, campos obligatorios y generatedAt inválido', () => {
    const errors = collectArtifactErrors({
      ...artifact(),
      generatedAt: 'ayer',
      items: [
        'no soy objeto',
        artifactItem({ editorial: '', title: '', available: 'si', fetchedAt: 'ayer' }),
      ],
    });
    assert.ok(errors.some((e) => e.startsWith('generatedAt:')));
    assert.ok(errors.includes('items[0]: debe ser un objeto'));
    assert.ok(errors.includes('items[1].editorial: requerido (texto no vacío)'));
    assert.ok(errors.includes('items[1].title: requerido (texto no vacío)'));
    assert.ok(errors.includes('items[1].available: requerido (true o false)'));
    assert.ok(errors.some((e) => e.startsWith('items[1].fetchedAt:')));
    assert.ok(collectArtifactErrors({ version: 1, items: 'nope' }).includes('items: debe ser una lista'));
  });

  it('valida los opcionales del artefacto', () => {
    const scenarios = [
      artifactItem({ url: '' }),
      artifactItem({ url: 'ftp://x' }),
      artifactItem({ url: 'no es url' }),
      artifactItem({ price: -1 }),
      artifactItem({ price: 'diez' }),
      artifactItem({ currency: 'X' }),
      artifactItem({ note: 1 }),
    ];
    for (const item of scenarios) {
      assert.ok(collectArtifactErrors(artifact([item])).length > 0, JSON.stringify(item));
    }
  });
});

describe('services/availability: carga del artefacto', () => {
  beforeEach(() => resetAvailabilityCache());

  it('carga el artefacto, cachea una copia e indexa por clave', () => {
    const dir = buildTo(demoDoc());
    const first = loadAvailability({ availabilityDir: dir });
    const second = loadAvailability({ availabilityDir: dir });
    assert.ok(first);
    assert.equal(first, second);
    assert.equal(first.version, 1);
    assert.equal(first.generatedAt, GENERATED_AT);
    assert.deepEqual(first.sources, ['manual']);
    assert.equal(first.byKey.get(availabilityKey('Monster', 'Ivrea')).available, true);
    assert.equal(first.byKey.get(availabilityKey('Pluto', 'Ivrea')).available, false);
    assert.equal(first.byKey.get(availabilityKey('Monster', 'Panini')).available, true);
  });

  it('carga el artefacto versionado de producción (vacío)', () => {
    const index = loadAvailability({ availabilityDir: DEFAULT_AVAILABILITY_DIR });
    assert.ok(index);
    assert.equal(index.version, 1);
    assert.deepEqual(index.items, []);
    assert.deepEqual(index.sources, ['manual']);
  });

  it('artefacto ausente devuelve null y avisa al logger', () => {
    const warnings = [];
    const dir = tempDir();
    assert.equal(loadAvailability({ availabilityDir: dir, logger: { warn: (m) => warnings.push(m) } }), null);
    assert.equal(warnings.length, 1);
  });

  it('falta solo el manifest o solo el dataset -> null', () => {
    const missingManifest = buildTo(demoDoc());
    fs.rmSync(path.join(missingManifest, MANIFEST_FILENAME));
    assert.equal(loadAvailability({ availabilityDir: missingManifest }), null);

    const missingDataset = buildTo(demoDoc());
    fs.rmSync(path.join(missingDataset, DATASET_FILENAME));
    assert.equal(loadAvailability({ availabilityDir: missingDataset }), null);
  });

  it('manifest inválido, versión no soportada o sha inválido -> null', () => {
    const badJson = buildTo(demoDoc());
    fs.writeFileSync(path.join(badJson, MANIFEST_FILENAME), '{ no json');
    assert.equal(loadAvailability({ availabilityDir: badJson }), null);

    const notObject = buildTo(demoDoc());
    fs.writeFileSync(path.join(notObject, MANIFEST_FILENAME), '"nope"');
    assert.equal(loadAvailability({ availabilityDir: notObject }), null);

    const badVersion = buildTo(demoDoc());
    writeManifest(badVersion, { ...readManifest(badVersion), version: 99, schemaVersion: 99 });
    assert.equal(loadAvailability({ availabilityDir: badVersion }), null);

    const badSha = buildTo(demoDoc());
    writeManifest(badSha, { ...readManifest(badSha), sha256: 'nope' });
    assert.equal(loadAvailability({ availabilityDir: badSha }), null);
  });

  it('checksum, count o bytes que no coinciden -> null', () => {
    const checksum = buildTo(demoDoc());
    fs.writeFileSync(
      path.join(checksum, DATASET_FILENAME),
      Buffer.concat([fs.readFileSync(path.join(checksum, DATASET_FILENAME)), Buffer.from([0])])
    );
    assert.equal(loadAvailability({ availabilityDir: checksum }), null);

    const count = buildTo(demoDoc());
    writeManifest(count, { ...readManifest(count), count: 99 });
    assert.equal(loadAvailability({ availabilityDir: count }), null);

    const bytes = buildTo(demoDoc());
    writeManifest(bytes, { ...readManifest(bytes), bytes: 1 });
    assert.equal(loadAvailability({ availabilityDir: bytes }), null);
  });

  it('gzip corrupto o JSON inválido con checksum consistente -> null', () => {
    const badGzip = buildTo(demoDoc());
    const notGzip = Buffer.from('esto no es gzip');
    fs.writeFileSync(path.join(badGzip, DATASET_FILENAME), notGzip);
    writeManifest(badGzip, {
      ...readManifest(badGzip),
      bytes: notGzip.length,
      sha256: sha256(notGzip),
    });
    assert.equal(loadAvailability({ availabilityDir: badGzip }), null);

    const badJson = buildTo(demoDoc());
    const notJson = gzipDeterministic('esto no es json');
    fs.writeFileSync(path.join(badJson, DATASET_FILENAME), notJson);
    writeManifest(badJson, {
      ...readManifest(badJson),
      bytes: notJson.length,
      sha256: sha256(notJson),
    });
    assert.equal(loadAvailability({ availabilityDir: badJson }), null);
  });

  it('payload con versión no soportada -> null', () => {
    const dir = buildTo(demoDoc());
    rewritePayload(dir, { version: 2, generatedAt: GENERATED_AT, sources: ['manual'], items: [] });
    assert.equal(loadAvailability({ availabilityDir: dir }), null);
  });

  it('cachea negativamente un artefacto corrupto sin re-leer ni re-loguear', () => {
    const dir = buildTo(demoDoc());
    fs.rmSync(path.join(dir, MANIFEST_FILENAME));
    let warnings = 0;
    const logger = { warn: () => (warnings += 1) };
    assert.equal(loadAvailability({ availabilityDir: dir, logger }), null);
    assert.equal(loadAvailability({ availabilityDir: dir, logger }), null);
    assert.equal(warnings, 1);

    resetAvailabilityCache();
    assert.equal(loadAvailability({ availabilityDir: dir, logger }), null);
    assert.equal(warnings, 2);
    assert.ok(NEGATIVE_CACHE_TTL_MS > 0);
  });

  it('desempata por fetchedAt: misma clave y mismo externalId conservan el más nuevo', () => {
    const dir = buildTo(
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
    assert.ok(index.byKey.has(availabilityKey('Pluto Reeditado', 'Ivrea')));
    assert.ok(!index.byKey.has(availabilityKey('Pluto', 'Ivrea')));
    assert.equal(index.byKey.size, 2);
  });
});

describe('services/availability: join y attach', () => {
  beforeEach(() => resetAvailabilityCache());

  it('hace match por título normalizado + editorial (publisher o editorial)', () => {
    const index = loadAvailability({ availabilityDir: buildTo(demoDoc()) });
    assert.equal(lookupAvailability({ title: 'MONSTER', publisher: 'ivrea' }, index).available, true);
    assert.equal(lookupAvailability({ title: 'Pluto', editorial: 'IVREA' }, index).available, false);
    assert.equal(lookupAvailability({ title: 'Monster', publisher: 'Panini' }, index).available, true);
    assert.equal(lookupAvailability({ title: 'Monster' }, index), null);
    assert.equal(lookupAvailability({ title: 'Otra', publisher: 'Ivrea' }, index), null);
    assert.equal(lookupAvailability(null, index), null);
    assert.equal(lookupAvailability({ title: 'Monster', publisher: 'Ivrea' }, null), null);
  });

  it('adjunta availability sin tocar score, orden ni campos existentes', () => {
    const dir = buildTo(demoDoc());
    const items = [
      { title: 'Monster', publisher: 'Ivrea', score: 5, reason: 'x' },
      { title: 'Pluto', publisher: 'Ivrea', score: 3, reason: 'y' },
      { title: 'Monster', publisher: 'Panini', score: 1, reason: 'z' },
      { title: 'Monster', score: 0.5, reason: 'sin editorial' },
    ];
    const enriched = attachAvailability(items, { availabilityDir: dir });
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
    assert.equal(items[0].availability, undefined);
  });

  it('sin artefacto o sin match devuelve la misma lista (no bloquea)', () => {
    const items = [{ title: 'Otra', publisher: 'Ivrea', score: 1 }];
    assert.equal(attachAvailability(items, { availabilityDir: tempDir() }), items);
    assert.equal(attachAvailability(items, { availabilityDir: buildTo(demoDoc()) }), items);
    assert.equal(attachAvailability([], { availabilityDir: buildTo(demoDoc()) }).length, 0);
    assert.equal(attachAvailability(null, { availabilityDir: buildTo(demoDoc()) }), null);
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

      const availabilityDir = buildTo(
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
