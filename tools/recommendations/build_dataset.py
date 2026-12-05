"""Assemble the offline recommendation dataset from a raw AniList cache.

Output (under ``shared/recommendations/dataset/`` by default):

- ``dataset.json.gz``: works with sparse vectors, shared vocabulary and IDF.
- ``manifest.json``: version, dates, top-N, vocabulary size, count and the
  SHA-256 of the gzip file so the runtime can reject a corrupt/incompatible
  dataset without crashing.

The gzip container is deterministic (fixed mtime, sorted keys), but the payload
includes ``generatedAt``: pass an explicit ``--generated-at`` to get
byte-identical files and a stable checksum across runs on the same cache.
Without it, ``generatedAt`` defaults to the current UTC time and the checksum
changes (the container itself is still deterministic for a fixed payload).
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

try:  # script execution (python tools/recommendations/build_dataset.py)
    from build_features import DEFAULT_MAX_TERMS, build_features
except ImportError:  # package import (tests)
    from .build_features import DEFAULT_MAX_TERMS, build_features

DATASET_VERSION = 1
# AniList caps a single Page walk at 5000 entries, so 5000 is the practical
# ceiling for a popularity-ordered snapshot without partitioning queries.
DEFAULT_TOP_N = 5000
DEFAULT_VOCAB_TERMS = DEFAULT_MAX_TERMS
DATASET_FILENAME = "dataset.json.gz"
MANIFEST_FILENAME = "manifest.json"
SOURCE = "anilist"
REQUIRED_ITEM_FIELDS = ("id", "title", "vector")
NORM_TOLERANCE = 1e-3


def select_top_n(media_items: Iterable[Dict[str, Any]], top_n: int) -> List[Dict[str, Any]]:
    """Deduplicate by AniList id and keep the most popular ``top_n`` works."""

    unique: Dict[int, Dict[str, Any]] = {}
    for media in media_items:
        if not isinstance(media, dict) or media.get("id") is None:
            continue
        identifier = int(media["id"])
        unique.setdefault(identifier, media)

    ordered = sorted(
        unique.values(),
        key=lambda media: (-int(media.get("popularity") or 0), int(media["id"])),
    )
    if top_n is None or top_n <= 0:
        return ordered
    return ordered[: int(top_n)]


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def build_dataset(
    media_items: Iterable[Dict[str, Any]],
    *,
    top_n: int = DEFAULT_TOP_N,
    max_terms: int = DEFAULT_VOCAB_TERMS,
    version: int = DATASET_VERSION,
    generated_at: Optional[str] = None,
    anilist_snapshot: Optional[str] = None,
) -> Dict[str, Any]:
    """Build the in-memory dataset payload."""

    selected = select_top_n(media_items, top_n)
    vocabulary, idf, items = build_features(selected, max_terms)
    generated_at = generated_at or utc_now_iso()
    anilist_snapshot = anilist_snapshot or generated_at[:10]

    return {
        "version": int(version),
        "generatedAt": generated_at,
        "anilistSnapshot": anilist_snapshot,
        "source": SOURCE,
        "config": {"topN": int(top_n), "tagVocabSize": len(vocabulary)},
        "vocabulary": vocabulary,
        "idf": idf,
        "items": items,
    }


def encode_dataset(dataset: Dict[str, Any]) -> bytes:
    """Deterministic gzip of the dataset JSON."""

    raw = json.dumps(
        dataset,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return gzip.compress(raw, compresslevel=9, mtime=0)


def build_manifest(dataset: Dict[str, Any], gzip_bytes: bytes) -> Dict[str, Any]:
    vocabulary = dataset.get("vocabulary") or []
    items = dataset.get("items") or []
    return {
        "version": int(dataset.get("version", DATASET_VERSION)),
        "generatedAt": dataset.get("generatedAt"),
        "anilistSnapshot": dataset.get("anilistSnapshot"),
        "source": dataset.get("source", SOURCE),
        "topN": int((dataset.get("config") or {}).get("topN", 0)),
        "vocabSize": len(vocabulary),
        "count": len(items),
        "sha256": hashlib.sha256(gzip_bytes).hexdigest(),
        "bytes": len(gzip_bytes),
    }


def write_dataset(
    dataset: Dict[str, Any],
    out_dir: str | Path,
) -> Dict[str, Any]:
    """Write ``dataset.json.gz`` + ``manifest.json`` and return the manifest."""

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)

    gzip_bytes = encode_dataset(dataset)
    manifest = build_manifest(dataset, gzip_bytes)

    dataset_path = out_path / DATASET_FILENAME
    tmp_dataset = dataset_path.with_suffix(".json.gz.tmp")
    tmp_dataset.write_bytes(gzip_bytes)
    tmp_dataset.replace(dataset_path)

    manifest_path = out_path / MANIFEST_FILENAME
    tmp_manifest = manifest_path.with_suffix(".json.tmp")
    tmp_manifest.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    tmp_manifest.replace(manifest_path)
    return manifest


def load_raw_media(raw_dir: str | Path) -> List[Dict[str, Any]]:
    """Read every cached ``page-*.json`` and return the flattened media list."""

    directory = Path(raw_dir)
    media: List[Dict[str, Any]] = []
    for path in sorted(directory.glob("page-*.json")):
        with path.open("r", encoding="utf-8") as handle:
            payload = json.load(handle)
        page = ((payload or {}).get("data") or {}).get("Page") or {}
        for item in page.get("media") or []:
            if isinstance(item, dict) and item.get("id") is not None:
                media.append(item)
    return media


def validate_dataset(dataset: Dict[str, Any]) -> List[str]:
    """Return a list of schema problems (empty means valid)."""

    errors: List[str] = []
    if not isinstance(dataset, dict):
        return ["dataset is not an object"]
    if not isinstance(dataset.get("version"), int):
        errors.append("version must be an integer")

    vocabulary = dataset.get("vocabulary")
    idf = dataset.get("idf")
    items = dataset.get("items")
    if not isinstance(vocabulary, list):
        errors.append("vocabulary must be a list")
        vocabulary = []
    if not isinstance(idf, list):
        errors.append("idf must be a list")
        idf = []
    if not isinstance(items, list):
        errors.append("items must be a list")
        items = []
    if len(vocabulary) != len(idf):
        errors.append("vocabulary and idf must have the same length")

    seen_terms = set()
    for position, term in enumerate(vocabulary):
        if not isinstance(term, str) or not term.strip():
            errors.append(f"vocabulary[{position}] must be a non-empty string")
            continue
        if term in seen_terms:
            errors.append(f"vocabulary contains duplicate term {term!r}")
        seen_terms.add(term)

    for position, value in enumerate(idf):
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
            or value <= 0
        ):
            errors.append(f"idf[{position}] must be a finite positive number")

    size = len(vocabulary)
    for position, item in enumerate(items):
        if not isinstance(item, dict):
            errors.append(f"items[{position}] is not an object")
            continue
        for field in REQUIRED_ITEM_FIELDS:
            if field not in item:
                errors.append(f"items[{position}] missing {field}")
        vector = item.get("vector")
        if not isinstance(vector, dict):
            errors.append(f"items[{position}].vector must be a sparse object")
            continue
        norm_squared = 0.0
        for key, weight in vector.items():
            try:
                index = int(key)
            except (TypeError, ValueError):
                errors.append(f"items[{position}].vector has non-integer index {key!r}")
                continue
            if index < 0 or index >= size:
                errors.append(f"items[{position}].vector index {index} out of range")
            if not isinstance(weight, (int, float)) or not math.isfinite(weight) or weight <= 0:
                errors.append(f"items[{position}].vector[{key}] invalid weight")
                continue
            norm_squared += float(weight) ** 2
        if vector and abs(math.sqrt(norm_squared) - 1.0) > NORM_TOLERANCE:
            errors.append(f"items[{position}].vector is not L2-normalised")

    config = dataset.get("config") or {}
    if isinstance(config, dict) and "topN" in config and len(items) > int(config["topN"]):
        errors.append("items exceed config.topN")

    return errors


def validate_files(dataset_path: str | Path, manifest_path: str | Path) -> List[str]:
    """Validate a dataset gzip against its manifest (checksum + schema)."""

    dataset_path = Path(dataset_path)
    manifest_path = Path(manifest_path)
    errors: List[str] = []
    if not dataset_path.exists():
        return [f"missing dataset: {dataset_path}"]
    if not manifest_path.exists():
        return [f"missing manifest: {manifest_path}"]

    gzip_bytes = dataset_path.read_bytes()
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    expected = manifest.get("sha256")
    actual = hashlib.sha256(gzip_bytes).hexdigest()
    if expected != actual:
        errors.append("sha256 mismatch")

    try:
        dataset = json.loads(gzip.decompress(gzip_bytes).decode("utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        return errors + [f"dataset is not valid gzip/json: {exc}"]

    errors.extend(validate_dataset(dataset))
    if "count" in manifest and int(manifest["count"]) != len(dataset.get("items") or []):
        errors.append("manifest count does not match dataset items")
    if "vocabSize" in manifest and int(manifest["vocabSize"]) != len(dataset.get("vocabulary") or []):
        errors.append("manifest vocabSize does not match dataset vocabulary")
    return errors


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Build the offline recommendations dataset.")
    parser.add_argument("--raw-dir", default=".cache/anilist-raw", help="raw page cache directory")
    parser.add_argument(
        "--out-dir",
        default="shared/recommendations/dataset",
        help="output directory for dataset.json.gz and manifest.json",
    )
    parser.add_argument("--top-n", type=int, default=DEFAULT_TOP_N)
    parser.add_argument("--max-terms", type=int, default=DEFAULT_VOCAB_TERMS)
    parser.add_argument("--version", type=int, default=DATASET_VERSION)
    parser.add_argument("--generated-at", default=None)
    parser.add_argument("--snapshot", default=None)
    args = parser.parse_args(argv)

    media = load_raw_media(args.raw_dir)
    if not media:
        print(f"no raw media found in {args.raw_dir}", file=sys.stderr)
        return 1

    dataset = build_dataset(
        media,
        top_n=args.top_n,
        max_terms=args.max_terms,
        version=args.version,
        generated_at=args.generated_at,
        anilist_snapshot=args.snapshot,
    )
    errors = validate_dataset(dataset)
    if errors:
        print("dataset validation failed:", file=sys.stderr)
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        return 1

    manifest = write_dataset(dataset, args.out_dir)
    print(
        f"wrote {manifest['count']} items, {manifest['vocabSize']} terms, "
        f"{manifest['bytes']} bytes to {args.out_dir}"
    )
    return 0


if __name__ == "__main__":  # pragma: no cover - CLI entry point
    raise SystemExit(main())
