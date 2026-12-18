# Alertas Dependabot — estado y aceptación (2026-12-18)

Registro de las alertas de seguridad de dependencias del repo y de las que se aceptaron de forma
consciente. **Fecha de relevamiento:** 2026-12-18.

## Resumen

- **Ninguna alerta abierta afecta dependencias de producción empaquetadas.** El gate de CI
  `npm audit --omit=dev --audit-level=high` da 0 en la raíz y en `mangacount.client`.
- Las deps de runtime que se empaquetan son `better-sqlite3`, `discord.js`, `electron-updater`,
  `fflate` y `undici`; `build.files` empaqueta `electron/**`, `shared/**`,
  `mangacount.client/dist/**` y `package.json`.
- El ETL de recomendaciones (`tools/recommendations/requirements.txt`) es tooling offline: no lo
  importa ni empaqueta Electron.

## Alertas aceptadas (dev / build-only)

| Grupo | Severidad | Dónde | Por qué no llega al binario | Revisar cuando |
|---|---|---|---|---|
| `tar` (via `electron-builder` / `app-builder-lib` / `@electron/rebuild` / `node-gyp`) | high / medium | `package-lock.json` (dev) | Solo se usa al empaquetar; el paquete publicado no incluye el toolchain | `app-builder-lib` o `@electron/rebuild` publiquen una versión con `tar >= 8.0.2` (o `node-gyp >= 13.2` compatible) y se valide `npm ci` + rebuild de `better-sqlite3` + empaquetado + smoke |
| `glob` (via `@electron/asar` / `@electron/universal`) | medium | `package-lock.json` (dev) | Solo empaquetado (`asar`) | `@electron/asar`/`@electron/universal` acepten `glob >= 14.0.6` (glob 9+ cambia la API que usa asar) |
| `minimatch` raíz (via `app-builder-lib` / `@electron/universal`) | medium | `package-lock.json` (dev) | Solo empaquetado | Los consumidores acepten `minimatch >= 11.0.8` sin cruzar major de forma incompatible |

**Por qué no se forzaron overrides hoy:** un override de `tar@8` rompió `node-gyp` al compilar
`better-sqlite3` (error `extract needs input or file`); `glob` 7→14 cambia la API usada por
`@electron/asar`; `minimatch` raíz 9/10→11 cruza major en consumidores de `app-builder-lib`. El
beneficio es bajo (build-time con insumos confiables) y el riesgo de romper la instalación/empaquetado es
alto. La aceptación se sostiene mientras el gate `--omit=dev` siga en 0 y estas alertas no aparezcan en
dependencias de producción.

## Seguimiento aparte (no es alerta Dependabot)

- `semver` 7.0.0–7.8.5 (2 moderadas) vía `electron-updater`: `npm audit --omit=dev` la reporta pero no
  falla el gate (`--audit-level=high`). Revisar al actualizar `electron-updater`.
- `requests` en `tools/recommendations/requirements.txt`: se subió el pin a `2.34.2` en el change
  `alertas-dependabot-2026-12` (resuelve las 2 moderadas del ETL).

## Cómo revisar

1. `gh api 'repos/Lubonch/MangaCount/dependabot/alerts?state=open&per_page=100' --paginate`.
2. Confirmar que ninguna alerta toque una dependencia de runtime empaquetada.
3. Revisar este documento y actualizar la fecha/condiciones si cambia el toolchain o si upstream publica
   los parches que faltan.
