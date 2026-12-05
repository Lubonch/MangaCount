#!/usr/bin/env node
// Offline availability ETL (dev/CI only; never packaged).
//
// Reads the manual/curated source (`shared/availability/manual.json`), validates
// it and emits the immutable runtime artifact:
//
//   shared/availability/dataset.json.gz   # normalized contract items
//   shared/availability/manifest.json     # schemaVersion/generatedAt/sources/count/bytes/sha256
//
// The gzip is deterministic: with the same input and a fixed `--generated-at`
// the bytes (and therefore the SHA-256) are stable. No network, no new
// dependencies, no scraping.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DATASET_FILENAME,
  DEFAULT_SOURCE,
  MANIFEST_FILENAME,
  SUPPORTED_AVAILABILITY_VERSION,
  availabilityKey,
} from '../../shared/availability/validate.js';
import { readManualSource } from './adapters/manual.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

export const DEFAULT_INPUT_PATH = path.join(ROOT, 'shared/availability/manual.json');
export const DEFAULT_OUT_DIR = path.join(ROOT, 'shared/availability');

export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function sourcesOf(items) {
  return [...new Set([DEFAULT_SOURCE, ...items.map((item) => item.source)])].sort();
}

// Stable ordering so regeneration is deterministic regardless of object/Map
// iteration: join key, then externalId, then fetchedAt.
function sortItems(items) {
  return [...items].sort((left, right) => {
    const leftKey = availabilityKey(left.title, left.editorial) ?? '';
    const rightKey = availabilityKey(right.title, right.editorial) ?? '';
    if (leftKey !== rightKey) return leftKey < rightKey ? -1 : 1;
    if (left.externalId !== right.externalId) return left.externalId < right.externalId ? -1 : 1;
    if (left.fetchedAt !== right.fetchedAt) return left.fetchedAt < right.fetchedAt ? -1 : 1;
    return 0;
  });
}

export function serializeDataset({ generatedAt, items }) {
  return JSON.stringify({
    version: SUPPORTED_AVAILABILITY_VERSION,
    generatedAt,
    sources: sourcesOf(items),
    items,
  });
}

export function gzipDeterministic(text) {
  return zlib.gzipSync(Buffer.from(text, 'utf8'), { level: 9 });
}

export function buildAvailability({
  inputPath = DEFAULT_INPUT_PATH,
  outDir = DEFAULT_OUT_DIR,
  generatedAt = new Date().toISOString(),
} = {}) {
  if (typeof generatedAt !== 'string' || Number.isNaN(Date.parse(generatedAt))) {
    throw new Error(`--generated-at inválido: ${generatedAt}`);
  }

  const items = sortItems(readManualSource({ inputPath }));
  const serialized = serializeDataset({ generatedAt, items });
  const datasetBytes = gzipDeterministic(serialized);
  const sources = sourcesOf(items);

  const manifest = {
    version: SUPPORTED_AVAILABILITY_VERSION,
    schemaVersion: SUPPORTED_AVAILABILITY_VERSION,
    generatedAt,
    sources,
    count: items.length,
    bytes: datasetBytes.length,
    sha256: sha256(datasetBytes),
  };

  fs.mkdirSync(outDir, { recursive: true });
  const datasetPath = path.join(outDir, DATASET_FILENAME);
  const manifestPath = path.join(outDir, MANIFEST_FILENAME);
  fs.writeFileSync(datasetPath, datasetBytes);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  return { datasetPath, manifestPath, manifest, items, sources };
}

export function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--generated-at') {
      options.generatedAt = argv[++index];
    } else if (arg === '--input') {
      options.inputPath = path.resolve(process.cwd(), argv[++index]);
    } else if (arg === '--out-dir') {
      options.outDir = path.resolve(process.cwd(), argv[++index]);
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`argumento desconocido: ${arg}`);
    }
  }
  return options;
}

const USAGE = `Uso: node tools/availability/build_availability.js [opciones]

  --generated-at <ISO>  Fecha del artefacto (default: ahora UTC). Usala para builds reproducibles.
  --input <path>        Fuente manual (default: shared/availability/manual.json).
  --out-dir <path>      Destino (default: shared/availability).
  -h, --help            Muestra esta ayuda.

Salida: ${DATASET_FILENAME} + ${MANIFEST_FILENAME}. Fuente por defecto: ${DEFAULT_SOURCE}.`;

export function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return;
  }
  try {
    const result = buildAvailability(options);
    console.log(
      `OK: ${result.manifest.count} ítem(s), ${result.manifest.bytes} bytes, sha256 ${result.manifest.sha256}`
    );
    console.log(`  ${path.relative(ROOT, result.datasetPath)}`);
    console.log(`  ${path.relative(ROOT, result.manifestPath)}`);
  } catch (err) {
    console.error(`FAIL: ${err?.message ?? err}`);
    process.exitCode = 1;
  }
}

const invokedDirectly =
  process.argv[1] != null && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main();
