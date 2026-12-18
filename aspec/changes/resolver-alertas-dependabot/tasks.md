# Tasks: Resolver alertas Dependabot pendientes (`semver`, `tar`, `minimatch`, `glob`)

## Exploración / línea base

- [ ] Registrar `npm ls tar glob minimatch semver` y las 22 alertas al 2026-12-18 (18 tar, 1 glob, 2
  minimatch raíz, 1 semver).
- [ ] Probar overrides en una rama y validar `npm install` (lock coherente, sin legacy roto).

## Overrides

- [ ] **semver**: override `semver` → `^7.8.6` (o acotado si rompe consumidores legacy); resuelve #177.
- [ ] **tar/node-gyp**: overrides `node-gyp ^13.2.0` + `tar ^8.0.2` (8.1.9); resuelve 18 alertas tar.
- [ ] **minimatch raíz**: overrides acotados `app-builder-lib` y `@electron/universal` → `^11.0.8`;
  resuelve #157/#158.
- [ ] **glob**: intentar `@electron/asar ^4.3.4` + `@electron/universal ^3.0.6` (+ `rimraf`/`temp` si
  aplica) para eliminar `glob 7.2.3`; resuelve #170. Si rompe, revertir y documentar aceptación.
- [ ] Revisar `release.yml`: `node-gyp` global de Windows (`12.4.0`) alineado si corresponde.

## Validación

- [ ] `npm install`, `npm ls` (versiones parcheadas; sin legacy roto) y `npm audit --omit=dev --audit-level=high` = 0.
- [ ] `npm test`, `npm run test:renderer:coverage`, `npm run lint:renderer`, `npm run build:renderer`.
- [ ] `npm run build:renderer && npx electron-builder --linux AppImage --publish never` + `npm run smoke:package`.
- [ ] Nota de validación Windows (node-gyp 13.2/NSIS) en CI/release por tag.

## Cierre

- [ ] Actualizar `docs/dependabot-alertas.md` con lo resuelto/lo que quede; PR a `develop`.
- [ ] QA review, merge, release (para llevar a `main` y cerrar alertas), verificar alertas y archivar el
  change.
