# Disponibilidad editorial (carga manual/curada)

Datos **informativos y opcionales** de disponibilidad editorial para las recomendaciones. Esta fase es
**manual/curada**: no hay scraping, ni red, ni dependencias nuevas. Se edita a mano una fuente y se
genera un artefacto local inmutable que la app consume.

> El análisis legal/ToS vive en
> [`docs/disponibilidad-editorial-tos.md`](../../docs/disponibilidad-editorial-tos.md).

## Archivos

- `manual.json`: **fuente editable**. Arranca vacío a propósito.
- `validate.js`: contrato compartido (validación manual + validación estricta del artefacto + clave de
  join).
- `dataset.json.gz`: **artefacto** normalizado que consume el runtime.
- `manifest.json`: versión, `generatedAt`, fuentes, `count`, `bytes` y `sha256` del `.gz`.
- `unmatched-report.json`: **reporte de curación** con las filas que no matchean el universo de
  recomendaciones. No se empaqueta.
- `join.js`: helpers de dedupe/join compartidos por el runtime y el builder.

`dataset.json.gz`, `manifest.json` y `unmatched-report.json` se **generan** con
[`tools/availability/build_availability.js`](../../tools/availability/build_availability.js) y se
commitean junto con `manual.json`. La app **no** lee `manual.json` en runtime.

## Cómo cargar o editar

1. Agregá un objeto dentro de `items` de `manual.json` por cada obra/edición. **No inventes stock**:
   cargá un dato solo si lo confirmaste con la editorial/comiquería y anotá la fecha.
2. Validá y regenerá el artefacto con una fecha fija (reproducible):

   ```bash
   node tools/availability/validate_manual.js
   node tools/availability/build_availability.js --generated-at 2026-12-05T00:00:00Z
   ```

   O `npm run build:availability -- --generated-at 2026-12-05T00:00:00Z`.
3. Commiteá `manual.json` **y** los tres archivos generados.
4. Reiniciá la app: el artefacto se lee de forma lazy y se cachea por proceso (ver
   [Inmutabilidad](#inmutabilidad-y-caché)).

### Esquema del documento fuente

```json
{
  "version": 1,
  "updatedAt": "2026-12-05T00:00:00Z",
  "items": []
}
```

- `version`: entero; hoy debe ser `1`.
- `updatedAt`: opcional, ISO-8601.
- `items`: lista; puede estar vacía.

### Esquema de un ítem fuente

```json
{
  "editorial": "Ivrea",
  "title": "Monster",
  "available": true,
  "source": "manual",
  "fetchedAt": "2026-12-05T00:00:00Z",
  "externalId": "ivrea-monster",
  "url": "https://www.ivrea.com.ar/",
  "note": "Confirmado con la comiquería",
  "price": 25000,
  "currency": "ARS"
}
```

Obligatorios en la fuente:

- `editorial`: editorial tal como se muestra (ej. `Ivrea`, `Panini`, `Ovni Press`).
- `title`: título de la obra/edición.
- `available`: `true` (hay stock) o `false` (agotado). Si **no sabés**, no cargues la fila: la
  ausencia significa **"sin dato"**, no "agotado".
- `fetchedAt`: fecha ISO-8601 con hora y zona (o `updatedAt` como alias).

Opcionales en la fuente (el build los completa):

- `source`: por defecto `manual`.
- `externalId`: id estable de la ficha en el origen; si falta, el build deriva
  `manual:<título normalizado>|<editorial normalizada>`. Sirve para **deduplicar y refrescar**; **no**
  se usa para cruzar con AniList.
- `url`, `note`: contexto para quien edita. La UI muestra la editorial y la fecha.
- `price`, `currency`: precio y moneda de 3 letras (`ARS`, `USD`, …).

`normalizedTitle` **no se escribe**: se deriva de `title` con
[`shared/recommendations/normalize.js`](../recommendations/normalize.js).

### Contrato del artefacto (estricto)

El `.gz` cumple el contrato del spec: **`source` y `externalId` son obligatorios** (el build los
completa si la fuente los omite), junto con `editorial`, `title`, `normalizedTitle`, `available` y
`fetchedAt`. `price`, `currency`, `url` y `note` siguen siendo opcionales. El runtime rechaza un
artefacto que no cumpla el contrato, cuyo `sha256`/`bytes`/`count` no coincida con el manifest, o cuya
versión no sea la soportada.

## Inmutabilidad y caché

El artefacto es **inmutable** para el runtime: no se reescribe ni se relee en caliente. `loadAvailability`
cachea una copia validada por directorio y aplica un **negative-cache de 30 s** para artefactos
corruptos (evita re-leer/re-loguear en cada recomendación). Por eso, **después de regenerar** hay que
**reiniciar la app** (o usar otro directorio en tests) para tomar el archivo nuevo.

## Cómo se cruza con las recomendaciones

- Clave de join: **título normalizado + editorial normalizada**. Mayúsculas, acentos y ruido de edición
  (`Vol.`, `Kanzenban`, …) no afectan el match.
- Las recomendaciones sin editorial conocida (p. ej. candidatas de AniList que no traen `publisher`) no
  muestran badge: no se adivina la editorial por título.
- Si hay filas duplicadas para la misma clave (o el mismo `externalId`), gana la de `fetchedAt` más
  reciente.
- La disponibilidad **nunca** cambia el score, el orden, el límite ni bloquea una recomendación. Si falta
  el artefacto, es inválido o no hay match, la recomendación se devuelve igual, sin badge.

## Reporte de no-matcheados

`unmatched-report.json` lista las filas curadas que **no** cruzan contra el universo de recomendaciones,
para distinguir "sin dato" de "no disponible". Usa la misma lógica de join que el runtime (dedupe por
`externalId` y por título normalizado + editorial) y cruza contra el dataset de AniList (títulos, sin
editorial) y el catálogo fijo (títulos con editorial).

- `publisher-mismatch`: el título está en el catálogo con otra editorial.
- `publisher-unknown`: el título está en el dataset pero sin editorial conocida; el runtime no puede
  confirmar el join.
- `no-title`: el título no aparece en ninguno de los dos universos.

Incluye la entrada curada, el motivo, `generatedAt`, el conteo y los conteos del universo. Es
determinístico con el mismo `--generated-at`; si no hay no-matcheados queda vacío (`count: 0`). **No se
empaqueta** en la app.

## Scraping (pendiente de permiso)

No se implementa scraping en esta fase. Cualquier automatización futura requerirá **permiso escrito**
de la editorial y respetar `robots.txt`/ToS; mientras tanto, esas fuentes se cubren con `manual.json`.
