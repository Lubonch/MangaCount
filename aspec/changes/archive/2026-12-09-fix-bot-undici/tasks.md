# Tasks: Fix — el bot de Discord no arranca por `undici` 8

## Implementación

- [x] `package.json`: `undici` → `^6.29.1`.
- [x] Regenerar `package-lock.json` (`npm install`) y confirmar dedupe con `npm ls undici`.
- [x] Correr `npm test` (incluye `discord-bot.test.js`) y `npm audit --omit=dev --audit-level=high`.
- [x] Verificación manual del bot con token real (conexión `conectado` y un comando que responda).
- [x] Commit y PR a `develop`.

## Release (cuando el owner apruebe)

- [x] Merge del PR a `develop`.
- [x] Release de parche **2.6.1** (bump + CHANGELOG, PR `develop → main`, CI completo, tag).
- [x] Verificar el bot en la app empaquetada de 2.6.1 y archivar este change.
