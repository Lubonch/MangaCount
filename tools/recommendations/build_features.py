"""Turn raw AniList media into sparse, L2-normalised feature vectors.

Everything here is pure Python (no NumPy) so it runs anywhere the ETL runs and
mirrors what the JS runtime will later compute. The representation is chosen for
size and low-end CPUs:

- the tag vocabulary is pruned to the most common terms (1-2k);
- IDF is precomputed once over the corpus and stored alongside the vocabulary;
- each work stores only its non-zero entries as ``{vocabularyIndex: weight}``,
  never a dense float array.

The raw tags are *not* kept in the dataset: their rank is folded into the weight.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections import Counter, defaultdict
from typing import Any, Dict, Iterable, List, Sequence, Tuple

# Weights per term source. Tags use their AniList ``rank`` normalised to 0..1.
GENRE_WEIGHT = 1.0
DEMOGRAPHIC_WEIGHT = 1.0
DEFAULT_MAX_TERMS = 1500

DEMOGRAPHIC_TAGS = {
    "shounen": "Shounen",
    "shonen": "Shounen",
    "seinen": "Seinen",
    "shoujo": "Shoujo",
    "shojo": "Shoujo",
    "josei": "Josei",
    "kids": "Kids",
}

_SPACES = re.compile(r"\s+")


def normalize_term(value: Any) -> str:
    """Normalise a tag/genre/demographic for vocabulary matching."""

    text = unicodedata.normalize("NFD", str(value or ""))
    text = "".join(char for char in text if unicodedata.category(char) != "Mn")
    text = text.lower()
    text = re.sub(r"[^a-z0-9\s]", " ", text)
    return _SPACES.sub(" ", text).strip()


def derive_demographic(media: Dict[str, Any]) -> str | None:
    """Map AniList demographic tags (Shounen, Seinen, ...) to a label."""

    for tag in media.get("tags") or []:
        if not isinstance(tag, dict):
            continue
        name = normalize_term(tag.get("name"))
        if name in DEMOGRAPHIC_TAGS:
            return DEMOGRAPHIC_TAGS[name]
    return None


def document_terms(media: Dict[str, Any]) -> Dict[str, Tuple[float, str]]:
    """Collect ``normalized_term -> (weight, display_name)`` for one work."""

    terms: Dict[str, Tuple[float, str]] = {}

    def add(display: Any, weight: float) -> None:
        key = normalize_term(display)
        if not key or weight <= 0:
            return
        previous = terms.get(key)
        # Same term from genre + tag (or repeated): keep the strongest signal.
        if previous is None or weight > previous[0]:
            terms[key] = (weight, str(display).strip())

    for genre in media.get("genres") or []:
        add(genre, GENRE_WEIGHT)

    for tag in media.get("tags") or []:
        if not isinstance(tag, dict):
            continue
        if tag.get("isGeneralSpoiler") or tag.get("isMediaSpoiler"):
            continue
        try:
            rank = float(tag.get("rank") or 0)
        except (TypeError, ValueError):
            rank = 0.0
        if rank <= 0:
            continue
        add(tag.get("name"), min(rank, 100.0) / 100.0)

    demographic = derive_demographic(media)
    if demographic:
        add(demographic, DEMOGRAPHIC_WEIGHT)

    return terms


def build_vocabulary(
    documents: Sequence[Dict[str, Tuple[float, str]]],
    max_terms: int = DEFAULT_MAX_TERMS,
) -> Tuple[List[str], Dict[str, int], List[str]]:
    """Select the top ``max_terms`` terms by document frequency.

    Returns ``(display_vocabulary, normalized_index, normalized_keys)``. The
    display_name chosen per term is the most frequent spelling (ties broken
    alphabetically) so results are deterministic.
    """

    document_frequency: Counter[str] = Counter()
    total_weight: Counter[str] = Counter()
    displays: Dict[str, Counter[str]] = defaultdict(Counter)

    for document in documents:
        for key, (weight, display) in document.items():
            document_frequency[key] += 1
            total_weight[key] += weight
            displays[key][display] += 1

    ranked = sorted(
        document_frequency,
        key=lambda key: (-document_frequency[key], -total_weight[key], key),
    )
    selected = ranked[: max(0, int(max_terms))]

    display_by_key = {
        key: sorted(displays[key].items(), key=lambda pair: (-pair[1], pair[0]))[0][0]
        for key in selected
    }
    vocabulary = [display_by_key[key] for key in selected]
    normalized_index = {key: position for position, key in enumerate(selected)}
    return vocabulary, normalized_index, selected


def compute_idf(
    documents: Sequence[Dict[str, Tuple[float, str]]],
    normalized_keys: Sequence[str],
) -> List[float]:
    """Smoothed IDF aligned with ``normalized_keys``."""

    corpus_size = len(documents)
    wanted = set(normalized_keys)
    document_frequency: Counter[str] = Counter()
    for document in documents:
        for key in document:
            if key in wanted:
                document_frequency[key] += 1
    return [
        math.log((corpus_size + 1.0) / (document_frequency[key] + 1.0)) + 1.0
        for key in normalized_keys
    ]


def sparse_vector(
    document: Dict[str, Tuple[float, str]],
    normalized_index: Dict[str, int],
    idf: Sequence[float],
    *,
    precision: int = 6,
) -> Dict[str, float]:
    """Build an L2-normalised sparse vector ``{str(index): weight}``.

    Entries that are zero after pruning/lookup are omitted entirely, so the
    serialised dataset never contains index holes or dense arrays.
    """

    weighted: Dict[int, float] = {}
    for key, (weight, _display) in document.items():
        index = normalized_index.get(key)
        if index is None:
            continue
        value = weight * idf[index]
        if value > 0:
            weighted[index] = value

    norm = math.sqrt(sum(value * value for value in weighted.values()))
    if norm == 0:
        return {}

    vector: Dict[str, float] = {}
    for index in sorted(weighted):
        value = weighted[index] / norm
        rounded = round(value, precision)
        if rounded > 0:
            vector[str(index)] = rounded
    return vector


def feature_item(media: Dict[str, Any], vector: Dict[str, float]) -> Dict[str, Any]:
    """Project a raw media node to the compact dataset item shape."""

    title = media.get("title") or {}
    titles = [title.get("romaji"), title.get("english"), title.get("native")]
    titles.extend(media.get("synonyms") or [])
    clean_titles: List[str] = []
    for value in titles:
        if isinstance(value, str) and value.strip() and value.strip() not in clean_titles:
            clean_titles.append(value.strip())

    preferred = clean_titles[0] if clean_titles else f"#{media.get('id')}"
    volumes = media.get("volumes")
    return {
        "id": int(media["id"]),
        "title": preferred,
        "titles": clean_titles,
        "genres": [genre for genre in (media.get("genres") or []) if isinstance(genre, str)],
        "demographic": derive_demographic(media),
        "popularity": int(media.get("popularity") or 0),
        "volumes": int(volumes) if isinstance(volumes, (int, float)) else None,
        "isAdult": bool(media.get("isAdult")),
        "countryOfOrigin": media.get("countryOfOrigin"),
        "vector": vector,
    }


def build_features(
    items: Iterable[Dict[str, Any]],
    max_terms: int = DEFAULT_MAX_TERMS,
) -> Tuple[List[str], List[float], List[Dict[str, Any]]]:
    """Compute ``(vocabulary, idf, items_with_sparse_vectors)``."""

    media_items = list(items)
    documents = [document_terms(media) for media in media_items]
    vocabulary, normalized_index, normalized_keys = build_vocabulary(documents, max_terms)
    idf = compute_idf(documents, normalized_keys)
    featured = [
        feature_item(media, sparse_vector(document, normalized_index, idf))
        for media, document in zip(media_items, documents)
    ]
    return vocabulary, idf, featured
