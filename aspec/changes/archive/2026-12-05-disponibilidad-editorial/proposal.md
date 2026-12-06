# Proposal: Disponibilidad editorial (informativa y opcional)

## Problem

El issue **#141** (padre de este change, issue **#159**) pide, además del sistema de recomendaciones
local ya mergeado (fases 1–4: dataset + ETL, motor runtime, orquestación con `recommendations.source`,
UI/i18n), la **disponibilidad editorial**: saber si una obra recomendada está disponible en una
editorial concreta. La release **v2.5.3** está parkeada esperando este change.

El análisis previo marcó la disponibilidad como **P1** por dos motivos: **riesgo legal/ToS** al
reutilizar datos de catálogos ajenos y **fragilidad** del scraping ante cambios de HTML. El owner
decidió un enfoque de **scraping acotado + revisión de ToS primero**, difiriendo la elección de
editoriales iniciales a esta fase.

El relevamiento de ToS/robots (`docs/disponibilidad-editorial-tos.md`) concluye que **ninguna de las
editoriales candidatas permite claramente la reutilización automatizada de sus datos**: Ivrea no
publica stock ni términos, y Panini prohíbe expresamente copiar/reproducir/distribuir en sus ToS.
Ovni Press es técnicamente la más apta (robots permisivo para catálogo, sitemap y JSON-LD de stock),
pero sus ToS de grupo limitan el uso a lo "privado y no comercial". Por lo tanto el change debe nacer
con un **fallback de carga manual/curada** y no asumir scraping libre.

## Proposed change

Implementar la disponibilidad editorial como **dato informativo, opcional y no bloqueante**, con
adaptadores aislados por editorial y un camino de carga manual/curada como base.

- **Contrato de disponibilidad por ítem**:
  `{ source, externalId, editorial, title, normalizedTitle, available, price?, currency?, url?, fetchedAt }`.
  `source` identifica la editorial/fuente y `fetchedAt` la fecha del dato; ambos son obligatorios.
- **Adaptadores aislados por editorial**: un módulo por fuente que expone el mismo contrato de salida.
  Un adaptador que falla no afecta a los demás ni a las recomendaciones: la disponibilidad es
  best-effort.
- **Artefacto local versionado** (análogo al dataset de AniList): `shared/availability/dataset.json.gz`
  + `manifest.json` (versión, `generatedAt`, count, editoriales incluidas, checksum SHA-256). Se
  consume desde JavaScript en runtime; **no** se ejecuta scraping en runtime.
- **ETL offline como tooling** (fuera del bundle): scraping acotado y normalización. La decisión de
  lenguaje se fija en el design (Node ETL, sin dependencias nuevas, reutilizando `undici` y la
  normalización de títulos del repo). Sin Python en runtime; el artefacto se lee desde JS.
- **Join** por `externalId` del origen y, cuando no exista mapeo, por **normalización de título**
  (`shared/recommendations/normalize.js`) más editorial. El ETL emite un **reporte de no-matcheados**
  para que la falta de datos no se confunda con "no disponible".
- **Fallback de carga manual/curada**: una fuente "manual" editable (JSON propio) que produce el mismo
  contrato. Es la vía para las editoriales sin permiso de scraping y para datos que el sitio no
  publica (p. ej. Ivrea, que solo publica catálogo y calendario).
- **Respeto de robots/ToS**: cada adaptador documenta su fuente, su `robots.txt` y su ToS; si no hay
  permiso, la fuente se marca como **manual** y no se scrapea. Datos mínimos: nada de sinopsis,
  portadas ni material con copyright más allá de lo imprescindible para identificar el título.
- **Refresco como paso de release/flags**: regenerar el artefacto es un paso de release (o un flag
  explícito), no un proceso en segundo plano de la app. El dataset es inmutable en runtime.

## Scope

In scope:

- Análisis de ToS/robots y short-list de editoriales (`docs/disponibilidad-editorial-tos.md`).
- Contrato de disponibilidad, artefacto local (`shared/availability/`) y su validación de esquema.
- Adaptadores aislados (uno por fuente viable) y fuente "manual/curada".
- Join por `externalId`/título normalizado con reporte de no-matcheados.
- Tests del contrato, del join y de que la disponibilidad nunca bloquea una recomendación.
- i18n ES/EN para el badge y el filtro, y un filtro **opcional** "solo disponibles" (default
  desactivado). El filtro se implementa en una fase posterior de este change.

Out of scope:

- Ejecutar scraping dentro de la app o empaquetar navegadores/intérpretes.
- Garantizar stock exacto: el dato es informativo y puede estar desactualizado.
- Scrapear editoriales sin permiso escrito (Ivrea, Panini AR/ES) o sortear `robots.txt`/ToS.
- Cambiar el modelo de feedback, `SCHEMA_VERSION` o la UI de colección.

## Risks

- **Riesgo legal/ToS**: reutilizar datos de terceros. Mitigación: `docs/disponibilidad-editorial-tos.md`
  con veredicto por editorial; scraping acotado solo con permiso; fallback manual/curada como base;
  datos mínimos y atribución de `source`/`fetchedAt`.
- **Fragilidad del scraping**: cambios de HTML/plataforma. Mitigación: adaptadores aislados, parseo de
  datos estructurados (JSON-LD) cuando exista, y degradación a "sin dato" sin afectar la app.
- **Datos incompletos o desactualizados**: el join puede fallar o el stock cambiar. Mitigación:
  `reporte de no-matcheados`, `fetchedAt` visible en el badge, y disponibilidad opcional que nunca
  bloquea recomendaciones.
- **Artefacto crece / se vuelve ruidoso**: Mitigación: solo campos mínimos, gzip + checksum, y top de
  títulos relevantes al catálogo de recomendaciones.
- **Confundir "no disponible" con "sin dato"**: Mitigación: modelar `available` como booleano solo
  cuando la fuente lo afirma; ausencia de ítem = "sin dato", no "agotado".
