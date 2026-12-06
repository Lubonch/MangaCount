// Guards the electron-builder `files` list against runtime imports that fall
// outside the packaged app.asar. A missing entry crashes the app at startup
// (ERR_MODULE_NOT_FOUND) and the test suite alone cannot catch it, because it
// runs against the repo and not against the bundle. This is what broke 2.2.5:
// `shared/i18n` was imported by the main process but was not in `files`.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const { build } = pkg;

function walkJs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJs(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// Minimal glob -> RegExp for the patterns used in `build.files` (`**`, `*`, `!`).
// `**/` matches zero or more directories, as in minimatch.
function globToRegExp(glob) {
  const body = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '.*');
  return new RegExp(`^${body}$`);
}

// Size budget for the bundled recommendation dataset. It ships inside the
// app.asar and is generated offline from the AniList ETL; if it grows past this
// cap the installer/download size is at risk, so the test fails instead of
// shipping an oversized artifact. Keep in sync with the ETL's manifest check.
const MAX_DATASET_GZIP_BYTES = 3 * 1024 * 1024; // 3 MB

const include = build.files.filter((p) => !p.startsWith('!')).map(globToRegExp);
const exclude = build.files.filter((p) => p.startsWith('!')).map((p) => globToRegExp(p.slice(1)));
const isPackaged = (rel) =>
  include.some((re) => re.test(rel)) && !exclude.some((re) => re.test(rel));

describe('packaging: build.files cubre los imports de runtime', () => {
  it('todo import relativo que sale de electron/ está incluido en el asar', () => {
    const missing = new Set();
    for (const file of walkJs(path.join(root, 'electron'))) {
      if (file.endsWith('.test.js')) continue;
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(/(?:from|import)\s+'(\.[^']+)'/g)) {
        const target = path.resolve(path.dirname(file), match[1]);
        const rel = path.relative(root, target).split(path.sep).join('/');
        if (rel.startsWith('electron/')) continue;
        if (!isPackaged(rel)) missing.add(rel);
      }
    }
    assert.deepEqual([...missing].sort(), [], `imports fuera del asar: ${[...missing].join(', ')}`);
  });

  it('los directorios compartidos que usa el main están en build.files', () => {
    assert.ok(isPackaged('shared/i18n/index.js'), 'shared/i18n');
    assert.ok(isPackaged('shared/recommendations/recommendationEngine.js'), 'shared/recommendations');
    assert.ok(isPackaged('mangacount.client/dist/index.html'), 'mangacount.client/dist');
  });

  it('el artefacto de disponibilidad está en build.files y el fixture demo no', () => {
    const dataset = 'shared/availability/dataset.json.gz';
    const manifest = 'shared/availability/manifest.json';
    assert.ok(isPackaged('shared/availability/validate.js'), 'validador de disponibilidad');
    assert.ok(isPackaged('shared/availability/manual.json'), 'fuente manual editable');
    assert.ok(isPackaged(dataset), 'dataset.json.gz dentro del asar');
    assert.ok(isPackaged(manifest), 'manifest.json dentro del asar');
    assert.ok(fs.existsSync(path.join(root, dataset)), 'el dataset de disponibilidad existe');
    assert.ok(fs.existsSync(path.join(root, manifest)), 'el manifest de disponibilidad existe');
    assert.ok(
      !isPackaged('shared/availability/unmatched-report.json'),
      'el reporte de no-matcheados no se empaqueta'
    );
    assert.ok(
      !isPackaged('electron/main/services/__fixtures__/availability/manual.json'),
      'el fixture demo no debe empaquetarse'
    );
  });

  it('los tests no se empaquetan', () => {
    assert.ok(!isPackaged('shared/i18n/i18n.test.js'));
  });

  it('el dataset de recomendaciones está en build.files', () => {
    const dataset = 'shared/recommendations/dataset/dataset.json.gz';
    assert.ok(isPackaged(dataset), 'dataset gzip dentro del asar');
    assert.ok(fs.existsSync(path.join(root, dataset)), 'el dataset gzip existe en el repo');
    assert.ok(
      isPackaged('shared/recommendations/dataset/manifest.json'),
      'manifest dentro del asar',
    );
  });

  it('el dataset gzip respeta el presupuesto de tamaño', () => {
    const dataset = path.join(root, 'shared/recommendations/dataset/dataset.json.gz');
    const { size } = fs.statSync(dataset);
    assert.ok(
      size <= MAX_DATASET_GZIP_BYTES,
      `dataset.json.gz pesa ${size} bytes y supera el máximo de ${MAX_DATASET_GZIP_BYTES} bytes (${MAX_DATASET_GZIP_BYTES / (1024 * 1024)} MB)`,
    );
  });
});

// Guards the Windows auto-update asset name. electron-builder derives the
// `path` it writes in `latest.yml` from the artifact name, but GitHub rewrites
// spaces in uploaded assets to dots. If the two differ (e.g. "MangaCount Setup
// 2.5.2.exe" vs "MangaCount.Setup.2.5.2.exe"), electron-updater requests a file
// that does not exist and gets a 404. Pinning a space-free artifactName keeps
// the local file, the `latest.yml` path and the GitHub asset identical.
describe('packaging: el instalador de Windows tiene un nombre estable', () => {
  const artifactName = build.nsis?.artifactName ?? build.win?.artifactName;

  it('define un artifactName sin espacios para el instalador NSIS', () => {
    assert.ok(artifactName, 'build.nsis.artifactName (o build.win.artifactName) debe estar definido');
    assert.ok(!/\s/.test(artifactName), `artifactName no debe contener espacios: "${artifactName}"`);
  });

  it('resuelve al mismo nombre que publica latest.yml y GitHub', () => {
    const resolved = artifactName
      .replace(/\$\{productName\}/g, build.productName)
      .replace(/\$\{version\}/g, pkg.version)
      .replace(/\$\{ext\}/g, 'exe');
    assert.equal(resolved, `${build.productName}-Setup-${pkg.version}.exe`);
    assert.ok(!/\s/.test(resolved), `el asset publicado no debe tener espacios: "${resolved}"`);
  });
});
