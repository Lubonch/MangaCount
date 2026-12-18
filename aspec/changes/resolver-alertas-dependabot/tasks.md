# Tasks: Resolver alertas Dependabot pendientes (`semver`, `tar`, `minimatch`, `glob`)

## Exploración / línea base

- [x] Registrar `npm ls tar glob minimatch semver` y las 22 alertas al 2026-12-18 (18 tar, 1 glob, 2
  minimatch raíz, 1 semver).
- [x] Probar overrides en una rama y validar `npm install` (lock coherente, sin legacy roto).

## Overrides

- [x] **semver**: override `semver` → `^7.8.6` (o acotado si rompe consumidores legacy); resuelve #177.
- [x] **tar/node-gyp**: overrides `node-gyp ^13.2.0` + `tar ^8.0.2` (8.1.9); resuelve 18 alertas tar.
- [x] **minimatch raíz**: overrides acotados por versión `minimatch@^10.0.0` y `minimatch@^9.0.0` →
  `^11.0.8` (el anidado `app-builder-lib`/`@electron/universal` dejaba inválido el legacy de asar en
  npm 12); resuelve #157/#158.
- [x] **glob**: `@electron/asar ^4.3.4` + `@electron/universal ^3.0.6` + `glob@^7.0.0 ^14.0.9`
  (rimraf/temp) elimina `glob 7.2.3`; resuelve #170 y valida empaquetado + smoke.
- [x] Revisar `release.yml`: `node-gyp` global de Windows (`12.4.0`) actualizado a `13.2.0`.

## Validación

- [x] `npm install`, `npm ls` (versiones parcheadas; sin legacy roto) y `npm audit --omit=dev --audit-level=high` = 0.
- [x] `npm test`, `npm run test:renderer:coverage`, `npm run lint:renderer`, `npm run build:renderer`.
- [x] `npm run build:renderer && npx electron-builder --linux AppImage --publish never` + `npm run smoke:package`.
- [x] Nota de validación Windows (node-gyp 13.2/NSIS) en CI/release por tag.

## Cierre

- [x] Actualizar `docs/dependabot-alertas.md` con lo resuelto/lo que quede; PR a `develop`.
- [ ] QA review, merge, release (para llevar a `main` y cerrar alertas), verificar alertas y archivar el
  change.
