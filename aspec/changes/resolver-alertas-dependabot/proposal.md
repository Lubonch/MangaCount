# Proposal: Resolver alertas Dependabot pendientes (`semver`, `tar`, `minimatch`, `glob`)

## Problem

Al 2026-12-18 quedan **22 alertas Dependabot abiertas**, y el owner pidió revisarlas para solucionarlas
(antes se habían aceptado/documentado):

- **semver** (#177, medium, **runtime**): `semver 7.7.4` vía `electron-updater` (`~7.7.3`), rango
  `>=7.0.0 <7.8.6`, parche **7.8.6**. No hay versión nueva de `electron-updater` que lo suba.
- **tar** (18: 17 high + 1 medium, dev/build): `tar 7.5.24` en `app-builder-lib` (dependencia directa
  `^7.5.7`) y en `@electron/rebuild/node-gyp@12.4.0`; parches 8.0.0/8.0.2.
- **minimatch raíz** (2 medium, dev/build): `10.2.6` en `app-builder-lib` (`^10.2.5`) y `9.0.9` en
  `@electron/universal@2.0.3`; parches 11.0.1/11.0.8. (Los legacy `3.1.5`/`5.1.9` no están en rango.)
- **glob** (#170, medium, dev/build): `glob 7.2.3` vía `@electron/asar@3.4.1` (pinned por
  `app-builder-lib`) y `rimraf@2.6.3` (vía `temp` ← `electron-winstaller`); parche **14.0.6**.

Novedades de registry que abren la puerta: `node-gyp@13.2.0` ya declara `tar ^8.0.2`;
`@electron/asar@4.3.4` usa `glob ^14.0.2` + `minimatch ^11.0.1`; `@electron/universal@3.0.6` usa
`@electron/asar ^4.0.0` (sin glob/minimatch); `semver@7.8.6` está publicado. El 2026-12-04 un override de
`tar@8` rompió `node-gyp 13.1.0`; con `13.2.0` (que ya declara tar 8) debería funcionar.

## Proposed change

Aplicar **overrides/upgrades en `package.json` raíz** y validar instalación, tests y empaquetado:

1. **semver**: override `semver` → `^7.8.6` (resuelve #177). Si choca con los consumidores legacy
   (5.7.3/6.3.2), usar overrides acotados a los padres que hoy usan 7.7.4 (`electron-updater`,
   `app-builder-lib`, `@electron/get`, `node-abi`, `node-api-version`, `node-gyp`, `@electron/rebuild`,
   `simple-update-notifier`, `global-agent`).
2. **tar + node-gyp**: overrides `node-gyp` → `^13.2.0` y `tar` → `^8.0.2` (último 8.1.9) para resolver
   las 18 alertas de tar; validar `npm ci`/install (rebuild de `better-sqlite3`) y el rebuild de
   `electron-builder` con `@electron/rebuild`.
3. **minimatch raíz**: overrides **acotados por versión** `"minimatch@^10.0.0": "^11.0.8"` y
   `"minimatch@^9.0.0": "^11.0.8"` (no tocar los legacy 3.1.5/5.1.9) para las 2 alertas medium. El
   override anidado por padre (`app-builder-lib`/`@electron/universal`) deja `ELSPROBLEMS` en npm 12
   porque se aplica a todo el subárbol e invalida el `minimatch 3.1.5` de `@electron/asar`.
4. **glob**: intentar eliminar `glob 7.2.3` con overrides/upgrades (`@electron/asar` → `^4.3.4`,
   `@electron/universal` → `^3.0.6`, `rimraf`/`temp` equivalentes si hace falta). Validar que
   `app-builder-lib` siga empaquetando (asar/universal/NSIS) y que el AppImage arranque. Si rompe el
   empaquetado, revertir este punto y dejar `glob` documentada como aceptada (dev/build-only).
5. **release.yml (Windows)**: revisar el `node-gyp` global (`12.4.0`) y alinearlo si corresponde
   (`13.2.0`); el build Windows se valida en el workflow de release.
6. **Docs**: actualizar `docs/dependabot-alertas.md` con lo resuelto y lo que quede;

Es un cambio de dependencias/toolchain: no altera comportamiento especificado; no agrega delta de specs.

## Validación obligatoria (local)

- `npm install` (regenerar lock), `npm ls tar glob minimatch semver` (solo versiones parcheadas; sin
  romper legacy necesarios).
- `npm test`, `npm run test:renderer:coverage`, `npm run lint:renderer`, `npm run build:renderer`.
- `npm audit --omit=dev --audit-level=high` → 0.
- `npm run build:renderer && npx electron-builder --linux AppImage --publish never` + `npm run
  smoke:package` (ejercita el rebuild nativo y el empaquetado con los overrides).
- Windows (node-gyp 13.2/NSIS) se valida en el CI/release por tag.
- **Requisito de toolchain**: Node 24 / npm ≥ 11 (npm 12 en CI/local). Los overrides con spec en la
  clave (`minimatch@^10.0.0`, `minimatch@^9.0.0`, `glob@^7.0.0`) son ignorados por npm 10.9.x
  (Node 22), que reintroduce `glob 7.2.3`/`minimatch 3.1.5` y falla `npm ci`. Por eso los workflows
  `test.yml`, `audit.yml` y `release.yml` usan `node-version: 24`.

## Scope

**In scope**: overrides/upgrades de `semver`, `node-gyp`, `tar`, `minimatch`, `glob`/`asar`/`universal`/
`rimraf`; ajuste de `release.yml` si aplica; `docs/dependabot-alertas.md`.

**Out of scope**: upgrades mayores de `electron`, `electron-builder`, `electron-updater` (no necesarios
para los parches); cambios de código de la app; regenerar el dataset/ETL.

## Risks

- **Overrides rompen el empaquetado/instalación** (asar 4, universal 3, tar 8, node-gyp 13): mitigar con
  validación local de install + tests + AppImage + smoke y fallback por grupo (revertir el override que
  rompe y documentar).
- **`semver 7.8.6` en consumidores legacy**: mitigar probando; usar overrides acotados si falla.
- **Windows con node-gyp 13.2 / tar 8**: no testeable local; validar en el release workflow; si falla,
  ajustar `release.yml` (mantener 12.4 global) o documentar.
- **`glob` no resoluble sin romper asar/temp**: mitigar dejando `glob` aceptada/documentada si asar 4 +
  rimraf no es viable.
- **npm 10 ignora overrides con spec en la clave**: Node 22 en CI rompería `npm ci`; se exige Node 24 /
  npm ≥ 11 en los workflows (`test.yml`, `audit.yml`, `release.yml`).

## Decisiones

- `resolver-semver` | **Elección**: override `semver ^7.8.6` | **Descartado**: actualizar
  `electron-updater` | **Justificación**: no hay versión nueva que lo suba y es una alerta de runtime
  medium. | **Refs**: `npm ls semver`, alarma #177 | **Estado**: propuesto
- `resolver-tar-nodegyp` | **Elección**: overrides `node-gyp ^13.2.0` + `tar ^8.0.2` | **Descartado**:
  `tar 8` con node-gyp 12 | **Justificación**: node-gyp 13.2 declara `tar ^8.0.2`; el 4/12 falló con
  13.1. | **Estado**: propuesto
- `resolver-minimatch` | **Elección**: overrides acotados por versión (`minimatch@^10.0.0`,
  `minimatch@^9.0.0` → `^11.0.8`) | **Descartado**: override global `minimatch ^11` y override anidado
  por padre (`ELSPROBLEMS` en npm 12 por el legacy 3.1.5 de asar) | **Justificación**: parchea solo
  las copias 9/10 y preserva los legacy 5.1.9 fuera de alerta. | **Estado**: propuesto
- `resolver-glob` | **Elección**: probar asar 4/universal 3/rimraf equivalente; si rompe, aceptar y
  documentar | **Descartado**: override global `glob 14` | **Justificación**: rompe consumidores
  legacy de glob. | **Estado**: propuesto
