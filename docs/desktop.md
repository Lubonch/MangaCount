# MangaCount Desktop — datos y plataformas

Documentación de la app de escritorio Electron: dónde viven los datos, cómo respaldarlos y
cómo resolver problemas comunes por plataforma.

## Ubicación de los datos (`userData`)

La app usa `app.getPath('userData')`, fuera del bundle:

| Plataforma | Ruta típica |
|---|---|
| Windows | `%APPDATA%\mangacount\` |
| Linux | `~/.config/mangacount/` |
| macOS (no soportado oficialmente) | `~/Library/Application Support/mangacount/` |

> La carpeta usa el `name` del `package.json` (`mangacount`), no el `productName` de
> electron-builder. Verificado corriendo el AppImage v1.0.0.

Contenido:

```text
<userData>/
├── mangacount.db          # base SQLite
├── mangacount.db-wal      # write-ahead log (temporal)
├── mangacount.db-shm      # shared memory (temporal)
├── preferences.json       # arranque en bandeja, backup y config del bot
├── discord-token.bin      # token del bot (cifrado con safeStorage, o plano si no hay soporte)
├── backups-restore/       # backups de seguridad previos a un restore
├── profiles/              # fotos de perfil subidas
│   └── profile_<id>_<uuid>.<ext>
├── covers/                # portadas cacheadas de AniList (<MangaId>.<ext>)
└── logs/
    ├── app.txt            # log actual
    └── app.YYYY-MM-DD.txt # logs rotados (al cambiar el día, sólo si había contenido)
```

`MANGACOUNT_DATA_DIR` sólo lo usa el script de traspaso; la app siempre abre `userData`.

## Formato del SQLite

Esquema en [`electron/main/db/schema.sqlite.sql`](../electron/main/db/schema.sqlite.sql). Seis
tablas:

- `Profile(Id, Name UNIQUE, ProfilePicture, CreatedAt)`
- `Format(Id, Name UNIQUE)`
- `Publisher(Id, Name UNIQUE)`
- `Manga(Id, Title, TotalVolumes, FormatId, PublisherId, ImageUrl, CreatedAt)`
- `Entry(Id, ProfileId, MangaId, PurchasedVolumes, PendingVolumes, IsComplete, IsPriority, CreatedAt, UpdatedAt, UNIQUE(ProfileId, MangaId))`
- `MangaExternalRef(Id, MangaId, Provider, ExternalId, CoverFile, UpdatedAt, UNIQUE(MangaId, Provider))`

Detalles:

- La app abre la conexión con `PRAGMA journal_mode = WAL` y `PRAGMA foreign_keys = ON`, por lo
  que `ON DELETE CASCADE` de `Entry` funciona al borrar `Profile`/`Manga`.
- La versión del esquema se guarda en `PRAGMA user_version` y las migraciones son versionadas
  (`electron/main/db/client.js`).
- **Estado cero**: una instalación nueva arranca **sin perfiles, sin editoriales y sin formatos**. El
  usuario crea el perfil (primer paso) y los catálogos que usa. Nada se siembra ni se re-siembra.
- Los catálogos son **case-insensitive**: el alta reusa una entrada existente que sólo difiera en
  mayúsculas/espacios (evita "Ivrea" vs "ivrea").
- `Profile.ProfilePicture` guarda una URL `mangacount://profiles/<archivo>`, no un path local.
- `MangaExternalRef` es **aditiva**: vincula un manga con una entrada externa (hoy `anilist`) sin
  tocar `Manga`/`Entry`. `CoverFile` es el nombre del archivo cacheado en `<userData>/covers/`.

## Portadas (AniList) y design system

- **Portadas**: el renderer busca en **AniList** (GraphQL, **sin API key**, rate limit ~30 req/min) y,
  al elegir un candidato, el main **descarga** la imagen a `<userData>/covers/<MangaId>.<ext>` y
  guarda el vínculo (`AniListId`) en `MangaExternalRef`. El **nombre local del manga no se cambia**.
  Las tarjetas resuelven la URL con `cover:all` (`{ mangaId: url }`) y, si no hay vínculo, muestran
  una **portada generada** (gradiente por hash del título + iniciales).
- **Bulk**: en Settings, *Traer portadas faltantes* recorre los mangas sin portada **de a lotes**
  (configurable, por defecto 20) con una **pausa entre lotes** (por defecto 5 min, con cuenta
  regresiva) además del espaciado dentro del lote, para no acercarse al límite de AniList; es
  **detenible**. El vínculo por manga también está en cada entrada del **Manga Library** del sidebar
  (botón 🖼️).
- **Design system**: tokens y temas en `mangacount.client/src/styles/` (`tokens.css`, `theme.css`);
  Inter self-hosted; los componentes no usan colores hardcodeados.

## Protocolo `mangacount://`

Las fotos de perfil no se sirven por HTTP: el proceso main registra un esquema custom
(`protocol.handle('mangacount', …)`) que lee `<userData>/profiles/<archivo>` y lo responde con
el `content-type` correcto. El renderer lo usa directo en `<img src="mangacount://profiles/…">`.

El mismo esquema sirve el host **`covers`** para las portadas cacheadas: el main lee
`<userData>/covers/<archivo>` (siempre con `path.basename` sobre el nombre) y responde con el
`content-type` de imagen. El renderer usa `mangacount://covers/<MangaId>.<ext>`.

## Ícono e integración del escritorio (Linux)

- La ventana usa el ícono de la app (`electron/assets/app-icon.png`).
- Al correr como **AppImage** (variable `APPIMAGE`), la app **registra sola** su `.desktop` +
  `~/.local/share/icons/hicolor/512x512/apps/mangacount.png` (idempotente, se rehace en cada arranque
  para seguir al AppImage actual tras una actualización). Así el lanzador y, sobre todo, **Wayland**
  (que resuelve el ícono por `app_id` ↔ `.desktop`, no por el ícono de ventana) muestran el logo.
- En `.deb`/`makepkg` el `.desktop` y el ícono los instala el sistema; la app no toca nada.

## Backup y restore integrados

La app trae backup/restore del **sistema completo** desde **Settings → Backup**:

- **Formato**: un `.zip` (`mangacount-backup-<YYYY-MM-DD-HHmm>.zip`) con `manifest.json`,
  `mangacount.db` (snapshot consistente con `db.backup()`, nunca copiando el `.db` vivo con WAL),
  `profiles/` (fotos de perfil) y `covers/` (portadas cacheadas). **No** incluye
  `preferences.json` ni `logs/`: la config es de la máquina, no del dato. Los backups creados antes
  de la 2.5.1 no traen `covers/`, así que al restaurarlos el cache de portadas queda vacío.
- **Retención**: se conservan los últimos **5** backups (se podan solo archivos con el patrón
  propio).
- **Automático (opcional, apagado por defecto)**: al habilitarlo exige un **destino** y al menos un
  **disparador** — *al iniciar* (si pasó más del intervalo desde el último backup) y/o *mientras la
  app corre* (cada X minutos). El destino debería estar en **otro disco** o carpeta sincronizada.
- **Restore**: valida el `.zip` (`manifest.json` + `PRAGMA integrity_check`), genera un backup de
  seguridad del estado actual en `backups-restore/`, cierra la base, limpia `-wal`/`-shm` y
  reemplaza `mangacount.db`, `profiles/` y `covers/`. Un backup con `app`/`schemaVersion`
  incompatible se rechaza sin tocar datos.
- **Indicador**: Settings muestra la fecha del último OK y, si falló, el error (que también queda
  en `logs/`).

## Modo residente en bandeja y autostart

La app queda **residente en la bandeja del sistema**: cerrar la ventana la **oculta** en vez de
salir. El menú del tray ofrece *Abrir*, *Estado del bot*, *Iniciar con el sistema* y *Salir* (único
camino para terminar el proceso). Un **lanzamiento manual** (abrir el AppImage/ejecutable) **muestra la
ventana**; arranca oculto **solo el autostart** (que pasa `--hidden`, y únicamente si *Arranque en
bandeja* está activo).

- **Instancia única**: un segundo lanzamiento que no obtiene el lock le pide a la instancia existente
  que muestre la ventana y **sale de inmediato** (`app.exit(0)`); evita instancias colgadas peleando el
  lock.
- **Autostart** (opcional, en Settings → General): Windows/macOS con `app.setLoginItemSettings`;
  Linux escribiendo o borrando `~/.config/autostart/mangacount.desktop` con la ruta real del
  ejecutable (`$APPIMAGE` o el binario del `.deb`). El toggle refleja el estado real del sistema.

## Bot de Discord (consulta y edición)

Bot **embebido en el proceso main**: arranca y se detiene con la app, sobre la **misma conexión
SQLite**, y expone slash commands guild-scoped. **Cada usuario usa su propio bot** (su aplicación, su
token, su servidor); no se comparte nada entre instalaciones, y la app es **mono-guild** (un `guildId`
por vez).

- **Consulta**: `/perfil`, `/buscar`, `/pendientes`, `/huecos`, `/a-punto`, `/stats`, `/status`,
  `/recomendar`.
- **Edición y administración** (piden confirmación y están limitadas a la allowlist): `/tomo`,
  `/actualizar`, `/pending`, `/prioridad`, `/nuevo`, `/backup`, `/ayuda`.

La configuración vive en **Settings → Bot**: toggle, **token** (cifrado con `safeStorage`; nunca en
texto plano ni en el repo), **Guild ID**, **allowlist de usuarios** (las User IDs, coma-separadas; con
la lista vacía no responde a nadie), **límite por página** (1–500, default 20), **respuestas efímeras**,
**TTL de confirmación** (1–60 min, default 5) y **recomendaciones por defecto** (1–10, default 5). El
**Application ID** no se carga en la app: se usa solo para armar la URL de invitación (ver el README).

UX: **autocomplete** del parámetro de serie, **paginación con botones** en los listados largos, **modal
precargado** de `pending`, **botones de acción** en `/buscar` y portadas adultas publicadas como
**spoiler**. Si un título coincide con 0 o más de una serie, el bot no escribe y pide desambiguar.

Sin token o sin red el bot queda *apagado* y la app funciona normal. Los fallos se registran en
`logs/`. La tabla completa de comandos está en el README.

## Recomendaciones

Motor local offline: la app empaqueta un dataset (`shared/recommendations/dataset/dataset.json.gz`,
vectores sparse generados desde AniList) y un motor runtime que puntúa candidatas por similitud con la
colección, sin red. La orquestación prueba las fuentes en este orden: **dataset local** (offline) →
**AniList en vivo** (grafo de recomendaciones colaborativas, sin API key) → **catálogo fijo** incluido;
si una no responde o no alcanza, pasa a la siguiente.

La preferencia `recommendations.source` (`auto|local|anilist`, default `auto`) elige la fuente desde
**Settings → Recomendaciones**: `auto` (todas, en el orden anterior), `local` (solo dataset offline) o
`anilist` (solo AniList en vivo).

El usuario puede marcar una recomendación como **"Ya lo tengo"** (la vincula a un manga propio vía
`MangaExternalRef`, o lo crea con el nombre que elija) o **"No viable"** (descarte permanente por
perfil). La lista mantiene su tamaño rellenando con la siguiente candidata, y las ya vistas se recuerdan
`seenTtlDays` días.

Los ajustes viven en **Settings → Recomendaciones**: `enabled` (default true), `limit` (1–25, default
10), `seenTtlDays` (1–365, default 30) y `source`.

> La disponibilidad editorial es **informativa y opcional**; ver la sección siguiente. El filtro
> `onlyAvailable` sigue diferido (no forma parte del contrato de esta fase).

## Disponibilidad editorial (manual/curada)

Cada recomendación puede mostrar un badge de disponibilidad con la editorial y la fecha del dato. Es
**información**: nunca cambia el puntaje, el orden, el límite ni bloquea una recomendación. Si no hay
dato, la tarjeta se muestra igual, sin badge. Un ítem ausente significa **"sin dato"**, no "agotado":
`available` solo es `true`/`false` cuando la fuente lo afirma.

La fuente de esta fase es **manual/curada** —sin scraping ni red—: se edita
[`shared/availability/manual.json`](../shared/availability/manual.json) y se genera un **artefacto
inmutable** (`shared/availability/dataset.json.gz` + `manifest.json`, con `sha256`). El runtime consume
el artefacto (no `manual.json`) de forma lazy y validada, verifica versión/checksum, lo indexa por
**título normalizado + editorial** (usando `shared/recommendations/normalize.js`) y adjunta
`availability` a los ítems que matchean. Las candidatas de AniList/dataset que no traen `publisher` no
muestran badge (no se adivina la editorial).

### Cómo cargar o editar disponibilidad

1. Editá `shared/availability/manual.json` (esquema y ejemplos en
   [`shared/availability/README.md`](../shared/availability/README.md)). No inventes stock: cargá un
   dato solo si lo confirmaste, con su `fetchedAt`. `source`/`externalId` son opcionales en la fuente:
   el build los completa.
2. Validá y regenerá el artefacto con una fecha fija (reproducible):

   ```bash
   node tools/availability/validate_manual.js
   node tools/availability/build_availability.js --generated-at 2026-12-05T00:00:00Z
   ```

   O `npm run build:availability -- --generated-at 2026-12-05T00:00:00Z`.
3. Commiteá `manual.json` **y** `dataset.json.gz` + `manifest.json` + `unmatched-report.json`, y
   reiniciá la app.

El builder también emite `unmatched-report.json`: las filas curadas que no cruzan contra el dataset de
recomendaciones/catálogo (motivos `no-title`, `publisher-mismatch`, `publisher-unknown`). Es material de
curación y **no se empaqueta**; un título sin match significa "sin dato", no "agotado".

El artefacto es **inmutable** y el runtime lo cachea por proceso (incluido un **negative-cache de 30 s**
para artefactos corruptos). Por eso, tras regenerarlo hay que **reiniciar la app** para tomar el archivo
nuevo. Si falta, es inválido o no hay match, las recomendaciones se devuelven igual, sin badge.

El artefacto de producción arranca **vacío** (`items: []`): la app funciona igual, sin badges. Los
tests usan un fixture demo en `electron/main/services/__fixtures__/availability/`, que no se empaqueta.

### Scraping (pendiente de permiso)

No se implementa scraping en esta fase. El análisis está en
[`docs/disponibilidad-editorial-tos.md`](disponibilidad-editorial-tos.md): ninguna editorial autoriza
claramente la reutilización automatizada. Cualquier fuente futura requerirá **permiso escrito** y
respetar `robots.txt`/ToS; mientras tanto se cubre con `manual.json`.

## Actualizaciones

La app actualiza **dentro de la app** donde el canal lo permite, y **avisa con un link** donde no:

| Canal | Comportamiento |
|---|---|
| Windows `.exe` (NSIS) | **Auto-update**: descarga e instala, y pide reiniciar |
| AppImage **corrido directo** | **Auto-update** (reemplaza el AppImage) |
| `.deb` (apt) | Link a la release de GitHub |
| Arch `makepkg` (`/opt`) | Link a la release de GitHub (lo maneja `pacman`) |

El **footer** muestra la versión actual y el estado (enlace `vX → vY`, “Descargando… X%”, **Reiniciar
para actualizar**). El chequeo **automático al abrir la app** se puede desactivar en
**Settings → General** (toggle *Buscar actualizaciones al abrir la app*); ahí mismo hay un botón
**Buscar actualización** manual. Se consulta `releases/latest`/metadatos de GitHub Releases, que
excluyen drafts/prereleases → solo se ofrecen releases **publicadas**.

> En Windows el instalador **no está firmado**: SmartScreen puede advertir (el auto-update igual
> funciona).

> **Nombrá el AppImage sin la versión** (p. ej. `MangaCount.AppImage`). Así el updater lo reemplaza
> **in place** al actualizar; si el nombre incluye la versión (`MangaCount-1.0.14.AppImage`), el
> updater crea un archivo **nuevo** con la versión nueva y borra el viejo, y los accesos directos
> dejan de apuntar a un archivo válido. Al reiniciar para aplicar la actualización, la app **reabre
> con la versión nueva**.

## Diagnóstico

Los errores del proceso main (excepciones no capturadas, promesas rechazadas, caída de procesos) y del
renderer (`window.onerror`, `unhandledrejection`, `ErrorBoundary`) se registran en `logs/app.txt`. La
**primera línea de cada sesión** incluye la versión, plataforma/arch y locale, para saber en qué build
ocurrió.

En **Settings → Diagnóstico** (toggleable) hay dos acciones: **Copiar diagnóstico** (copia al
portapapeles la versión + SO + las últimas 100 líneas de `app.txt`, para pegar en un reporte) y **Abrir
carpeta de logs**.

## Backup manual (alternativo)

Con la app **cerrada** (para que el WAL esté consolidado), copiá la carpeta `userData` completa:

```bash
# Linux
cp -a ~/.config/mangacount ~/.config/mangacount.bak-$(date +%F)
```

```powershell
# Windows (PowerShell)
Copy-Item -Recurse "$env:APPDATA\mangacount" "$env:APPDATA\mangacount.bak-$(Get-Date -Format yyyy-MM-dd)"
```

Alcanza con `mangacount.db` si querés sólo la colección, pero incluí `profiles/` para conservar
las fotos y `covers/` para conservar las portadas. Si copiás con la app abierta, pueden faltar
cambios recientes que estén en `-wal`.

Restaurar = reemplazar `mangacount.db` (+ `profiles/` y `covers/` si aplica) con la app cerrada.

## Troubleshooting por plataforma

### Windows (`.exe`)

- SmartScreen advierte porque el ejecutable no está firmado: *Más información → Ejecutar de
  todas formas*.
- Si el instalador no puede escribir en `%APPDATA%`, revisá permisos/antivirus.

### Debian / Ubuntu (`.deb`)

```bash
sudo apt install ./mangacount_<version>_amd64.deb
```

- Dependencias de escritorio faltantes en servidores headless: la app necesita entorno gráfico.

### Arch / otras distros (AppImage)

- Hacer ejecutable: `chmod +x MangaCount-<version>.AppImage`.
- Si falta FUSE: instalar `fuse2`/`libfuse2` o correr con
  `--appimage-extract-and-run`.
- En Arch y derivadas se puede instalar como paquete con el `PKGBUILD` del repo
  (`packaging/arch/`), que reempaqueta el AppImage y no requiere FUSE: ver el README.

### Base de datos bloqueada

Si el script de traspaso o un backup falla por *database is locked*, cerrá la app: sólo un
proceso puede escribir la SQLite (modo WAL admite lectores concurrentes, no dos escritores).

### La foto de perfil no carga

Verificá que el archivo exista en `<userData>/profiles/` y que el valor en
`Profile.ProfilePicture` empiece con `mangacount://profiles/`. Archivos huérfanos en
`profiles/` son inofensivos.

### Migración desde PostgreSQL falla

El script `electron/main/db/migrate-from-postgres.js` falla a propósito ante cualquier
diferencia. Revisá el mensaje (conteo por tabla, colisión `UNIQUE`, fila descartada o
spot-check); corregí el origen y volvé a intentar sobre una base destino nueva.
