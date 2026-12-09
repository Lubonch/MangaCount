# Tasks: Fix — el bot de Discord no arranca por `undici` 8

## Implementación

- [ ] `package.json`: `undici` → `^6.29.1`.
- [ ] Regenerar `package-lock.json` (`npm install`) y confirmar dedupe con `npm ls undici`.
- [ ] Correr `npm test` (incluye `discord-bot.test.js`) y `npm audit --omit=dev --audit-level=high`.
- [ ] Verificación manual del bot con token real (conexión `conectado` y un comando que responda).
- [ ] Commit y PR a `develop`.

## Release (cuando el owner apruebe)

- [ ] Merge del PR a `develop`.
- [ ] Release de parche **2.6.1** (bump + CHANGELOG, PR `develop → main`, CI completo, tag).
- [ ] Verificar el bot en la app empaquetada de 2.6.1 y archivar este change.
