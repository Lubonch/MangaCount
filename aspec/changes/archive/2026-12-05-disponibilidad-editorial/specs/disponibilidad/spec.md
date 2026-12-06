## ADDED Requirements

### Requirement: Disponibilidad editorial informativa y opcional

The system SHALL tratar la disponibilidad editorial como un dato **informativo y opcional** asociado a
las recomendaciones. La disponibilidad NO SHALL bloquear, filtrar por defecto ni retrasar la obtención
de recomendaciones: si el artefacto de disponibilidad falta, es inválido o no hay match, la
recomendación SHALL devolverse igual, sin badge. Un ítem sin dato SHALL distinguirse de un ítem
agotado: `available` solo es `true`/`false` cuando la fuente lo afirma.

#### Scenario: Sin datos de disponibilidad

- **WHEN** el artefacto de disponibilidad no existe, no parsea o su checksum/versión no coinciden
- **THEN** `recommendation:get` devuelve las mismas recomendaciones que sin disponibilidad, sin badge
  y sin error

#### Scenario: Sin match para una recomendación

- **WHEN** una recomendación no tiene coincidencia en el dataset de disponibilidad
- **THEN** se devuelve igual, se trata como "sin dato" (no como "no disponible") y no se descarta

### Requirement: Adaptadores aislados por editorial con origen y fecha

The system SHALL obtener la disponibilidad a través de **adaptadores aislados por editorial** que
emitan un contrato común con `source`, `externalId`, `editorial`, `title`, `normalizedTitle`,
`available` y `fetchedAt` obligatorios (más `price`, `currency`, `url` opcionales). La falla de un
adaptador NO SHALL afectar a los demás adaptadores ni a las recomendaciones.

#### Scenario: Un adaptador falla

- **WHEN** el adaptador de una editorial falla o devuelve datos inválidos
- **THEN** las demás fuentes y la generación de recomendaciones siguen funcionando, y el ítem queda
  como "sin dato" para esa fuente

#### Scenario: Origen y fecha presentes

- **WHEN** se genera un ítem de disponibilidad
- **THEN** incluye `source` (editorial/fuente) y `fetchedAt` (fecha ISO-8601), y el badge puede
  mostrar la antigüedad del dato

### Requirement: Artefacto local versionado y validado

The system SHALL consumir la disponibilidad desde un artefacto local e inmutable
(`shared/availability/dataset.json.gz`) acompañado por un `manifest.json` con versión, `generatedAt`,
fuentes incluidas, cantidad y checksum SHA-256, y SHALL rechazar un artefacto inválido, corrupto o
incompatible sin interrumpir la aplicación. El runtime NO SHALL ejecutar scraping.

#### Scenario: Artefacto válido

- **WHEN** la app arranca con un artefacto de disponibilidad válido
- **THEN** el runtime lo carga de forma lazy y puede resolver la disponibilidad sin hacer requests de red

#### Scenario: Artefacto inválido

- **WHEN** el manifest/checksum/versión no coinciden
- **THEN** el sistema registra el error, ignora el artefacto y continúa sin disponibilidad

### Requirement: Join por identificador externo y título normalizado

The system SHALL usar el `externalId` del origen como clave de **deduplicación y refresco** de cada
ítem (no como clave de cruce con AniList) y SHALL cruzar los ítems de disponibilidad con la app por
`normalizedTitle` más editorial, usando la normalización compartida del repositorio; si en el futuro
existe un identificador común como ISBN, podrá preferirse sin cambiar el contrato. El ETL SHALL
emitir un **reporte de no-matcheados** para distinguir "sin dato" de "no disponible".

#### Scenario: Match por título normalizado

- **WHEN** una recomendación y un ítem de disponibilidad comparten título normalizado y editorial
- **THEN** la recomendación incluye el campo opcional `availability`

#### Scenario: Reporte de no-matcheados

- **WHEN** se construye el artefacto
- **THEN** se genera un reporte con los títulos de disponibilidad que no cruzaron contra el catálogo,
  sin tratarlos como agotados

### Requirement: Fallback de carga manual o curada

The system SHALL soportar una fuente **manual/curada** (`source: "manual"`) con el mismo contrato, para
editoriales sin permiso de scraping o con datos que el sitio no publica. La fuente manual SHALL
fusionarse con las fuentes scrapeadas de forma determinística (gana el dato más reciente por
`fetchedAt`).

#### Scenario: Editorial sin permiso de scraping

- **WHEN** una editorial no autoriza el acceso automatizado (p. ej. Ivrea, Panini AR/ES)
- **THEN** su disponibilidad se carga manualmente y la app la muestra igual que una fuente scrapeada

#### Scenario: Fusión manual + scrape

- **WHEN** existe el mismo título en la fuente manual y en una fuente scrapeada
- **THEN** se conserva el dato con `fetchedAt` más reciente, sin duplicar ítems

### Requirement: Datos mínimos y respeto de robots/ToS

The system SHALL almacenar solo los datos mínimos necesarios para identificar disponibilidad
(título/editorial, disponibilidad y, opcionalmente, precio/URL), sin reproducir contenido con
copyright más allá de lo imprescindible. El scraping SHALL respetar `robots.txt` y los términos de uso
de cada fuente, y NO SHALL implementarse para fuentes cuyo uso automatizado no esté permitido o
requiera permiso no concedido.

#### Scenario: Fuente sin permiso

- **WHEN** una editorial prohíbe el acceso automatizado o su `robots.txt`/ToS no lo permiten
- **THEN** no se implementa un adaptador de scraping y la fuente se cubre con carga manual

#### Scenario: Datos mínimos

- **WHEN** se genera un ítem de disponibilidad
- **THEN** solo contiene los campos del contrato y ningún contenido protegido adicional

### Requirement: ETL offline y refresco por release o flags

The system SHALL generar el artefacto de disponibilidad mediante un **ETL offline** (tooling fuera del
bundle), sin ejecutar Python ni scraping en runtime; el artefacto se consume desde JavaScript. La
regeneración SHALL ser un paso de release o un flag explícito, nunca un proceso en segundo plano de la
aplicación.

#### Scenario: Refresco controlado

- **WHEN** se actualiza la disponibilidad
- **THEN** se regenera el artefacto en un paso de release/flag y el runtime solo lee el nuevo artefacto
  inmutable
