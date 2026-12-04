## ADDED Requirements

### Requirement: Dataset local versionado de AniList

The system SHALL incluir en el bundle un dataset local e inmutable construido a partir de AniList,
con un `manifest.json` que declare versión, fecha de generación, cantidad de obras y checksum, y SHALL
rechazar un dataset inválido o incompatible sin interrumpir la aplicación. El dataset SHALL contener
tags/géneros/demografía, popularidad y el identificador de AniList de cada obra.

#### Scenario: Dataset válido disponible

- **WHEN** la app arranca con un dataset local válido
- **THEN** el motor de recomendaciones puede usarlo sin hacer requests a AniList

#### Scenario: Dataset inválido o ausente

- **WHEN** el dataset no existe, no parsea o su checksum/versión no coinciden
- **THEN** la app registra el error y continúa con el flujo de recomendaciones actual (AniList en vivo y motor local), sin romper la UI

### Requirement: Motor de similitud local low-end

The system SHALL calcular recomendaciones en JavaScript puro, sin GPU ni modelos neuronales, usando
similitud de coseno entre el vector de gustos del perfil y los vectores del dataset, con memoria
acotada y carga lazy. El vector del perfil SHALL construirse a partir de las obras owned, resolviendo
el id de AniList por `MangaExternalRef` cuando exista.

#### Scenario: Recomendar sin red

- **WHEN** el perfil tiene obras y el dataset local está disponible, pero no hay conexión
- **THEN** `recommendation:get` devuelve hasta `limit` candidatas ordenadas por similitud, sin consultar AniList

#### Scenario: Perfil sin vínculos externos

- **WHEN** las obras owned no tienen `MangaExternalRef`
- **THEN** el vector se arma con los tokens del motor local (título, editorial, géneros) y la recomendación sigue funcionando

### Requirement: Disponibilidad editorial informativa

The system SHALL exponer por candidata un objeto `availability` con editorial, país, URL, estado y
`fetchedAt`, proveniente del ETL, y SHALL permitir filtrar por "solo disponibles". La ausencia o
antigüedad del dato NO SHALL impedir recomendar la obra.

#### Scenario: Candidata con disponibilidad

- **WHEN** una candidata tiene una entrada de disponibilidad en el dataset
- **THEN** la respuesta incluye `availability` y la UI muestra editorial y fecha del dato

#### Scenario: Candidata sin disponibilidad

- **WHEN** una candidata no tiene datos de editorial o están vencidos
- **THEN** se recomienda igual, sin badge de disponibilidad

#### Scenario: Filtro solo disponibles

- **WHEN** el usuario activa "solo disponibles"
- **THEN** se excluyen las candidatas sin disponibilidad vigente y la lista se completa con otras fuentes si hace falta

### Requirement: Orquestación de fuentes con fallback

The system SHALL resolver las recomendaciones según `recommendations.source` (`auto` por defecto):
usar el dataset local primero, completar con el grafo de AniList si faltan candidatas y, por último,
con el motor local actual. Los filtros de owned, "No viable", "Ya visto" y +18 SHALL aplicarse una
sola vez sobre la lista final.

#### Scenario: Fuente auto con dataset corto

- **WHEN** el dataset local devuelve menos de `limit` candidatas tras los filtros
- **THEN** el sistema completa la lista con AniList en vivo y luego con el motor local, sin duplicar ítems

#### Scenario: Fuente forzada

- **WHEN** `recommendations.source` es `local` o `anilist`
- **THEN** el sistema usa únicamente esa fuente y aplica el fallback solo ante error, informando el estado
