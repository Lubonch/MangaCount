# Alertas Dependabot — estado y aceptación (2026-12-18)

Registro de las alertas de seguridad de dependencias del repo y de las que se aceptaron de forma
consciente. **Fecha de relevamiento/actualización:** 2026-12-18.

## Resumen

- **Las 22 alertas abiertas al 2026-12-18 quedaron resueltas** por el change
  `resolver-alertas-dependabot` (overrides en `package.json` raíz); ver tabla abajo.
- El gate de CI `npm audit --omit=dev --audit-level=high` da 0 en la raíz y en `mangacount.client`.
  `npm audit` completo (incluidas devDependencies) también da 0.
- Las deps de runtime que se empaquetan son `better-sqlite3`, `discord.js`, `electron-updater`,
  `fflate` y `undici`; `build.files` empaqueta `electron/**`, `shared/**`,
  `mangacount.client/dist/**` y `package.json`.
- El ETL de recomendaciones (`tools/recommendations/requirements.txt`) es tooling offline: no lo
  importa ni empaqueta Electron.

## Alertas resueltas (overrides en `package.json` raíz)

| Grupo | Alertas | Resolución | Versión resultante |
|---|---|---|---|
| `semver` (#177, medium, runtime) | 1 | override global `semver: ^7.8.6` | `7.8.6` (incluye `electron-updater`) |
| `tar` (dev/build) | 18 | overrides `node-gyp: ^13.2.0` + `tar: ^8.0.2` | `node-gyp 13.2.0`, `tar 8.1.9` |
| `minimatch` raíz (dev/build) | 2 | overrides por versión `minimatch@^10.0.0` y `minimatch@^9.0.0` → `^11.0.8` | `11.0.18` |
| `glob` (#170, medium, dev/build) | 1 | overrides `@electron/asar: ^4.3.4`, `@electron/universal: ^3.0.6` y `glob@^7.0.0: ^14.0.9` | `asar 4.3.4`, `universal 3.0.6`, `glob 14.0.9` |

**Notas de implementación:**

- **Requisito Node 24 / npm ≥ 11:** los overrides con spec en la clave (`minimatch@^10.0.0`,
  `minimatch@^9.0.0`, `glob@^7.0.0`) requieren npm ≥ 11; npm 10.9.x (Node 22) los ignora,
  reintroduce `glob 7.2.3`/`minimatch 3.1.5` y rompe `npm ci`. Los workflows `test.yml`, `audit.yml` y
  `release.yml` usan `node-version: 24` (npm 12); no bajar los jobs Node a 22.
- **`minimatch`:** se probó primero el override anidado `"app-builder-lib": { "minimatch": "^11.0.8" }`
  + `"@electron/universal": { "minimatch": "^11.0.8" }`, pero npm 12 aplica los overrides anidados a
  todo el subárbol y dejaba `@electron/asar` con su `minimatch@3.1.5` marcado inválido
  (`npm ls` → `ELSPROBLEMS`). Se reemplazó por overrides acotados por versión (`minimatch@^10` y
  `minimatch@^9`), que parchean solo las copias 9/10 y preservan los legacy fuera de rango
  (`minimatch 5.1.9` en `filelist`, sin alerta).
- **`glob`:** `@electron/asar 4` y `@electron/universal 3` eliminan el `glob 7.2.3` del toolchain de
  empaquetado. Quedaba el `glob 7.2.3` de `rimraf@2.6.3` (`temp` ← `electron-winstaller`, solo
  Windows/Squirrel); se forzó `glob@^7.0.0 → ^14.0.9`. `rimraf` solo usa `glob` para patrones con
  magia y `temp` le pasa rutas literales; el empaquetado AppImage y el smoke se validaron con este
  override. El build NSIS de Windows no usa `electron-winstaller` (se valida en el release por tag).
- **`tar`/`node-gyp`:** `node-gyp 13.2.0` declara `tar ^8.0.2` y ya no aparece el error
  `extract needs input or file` que rompía con `node-gyp 13.1.0`; el rebuild de `better-sqlite3` y
  el `@electron/rebuild` de `electron-builder` funcionaron.
- **`release.yml`:** el paso Windows `Use node-gyp 12` se actualizó a `node-gyp@13.2.0` (misma línea
  que el override y soporte de Visual Studio 2026 con Node 24). Se valida en el release por tag.

## Validación local (2026-12-18)

- `npm install` + `npm ls tar glob minimatch semver` sin `ELSPROBLEMS`; versiones parcheadas y sin
  romper legacy.
- `npm audit --omit=dev --audit-level=high` → 0; `npm audit` completo → 0.
- `npm test` (525/525), `npm run test:renderer:coverage`, `npm run lint:renderer` (0 errores),
  `npm run build:renderer`.
- `npx electron-builder --linux AppImage --publish never` OK (rebuild nativo + asar/universal) y
  `xvfb-run -a npm run smoke:package` → `OK — la app empaquetada arrancó (v2.6.2, backend listo)`.

## Alertas aceptadas (dev / build-only)

**Ninguna al 2026-12-18 tras aplicar los overrides.** Si un override se revierte en el futuro, aplicar
el mismo criterio: solo es aceptable si no llega al binario y el gate `--omit=dev` sigue en 0.

## Seguimiento aparte (no es alerta Dependabot)

- `requests` en `tools/recommendations/requirements.txt`: se subió el pin a `2.34.2` en el change
  `alertas-dependabot-2026-12` (resuelve las 2 moderadas del ETL).

## Cómo revisar

1. `gh api 'repos/Lubonch/MangaCount/dependabot/alerts?state=open&per_page=100' --paginate`.
2. Confirmar que ninguna alerta toque una dependencia de runtime empaquetada.
3. Revisar este documento y actualizar la fecha/condiciones si cambia el toolchain o si upstream publica
   los parches que faltan.
