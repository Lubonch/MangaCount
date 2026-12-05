"""Fetch manga metadata from AniList into a raw on-disk cache.

This is part of the offline ETL (development/CI only). It is never imported or
executed by the Electron app: the app only reads the generated dataset.

The fetcher is intentionally defensive:

- paginates ``Page(perPage: 50, media: MANGA, sort: POPULARITY_DESC)``;
- retries transient failures (429/5xx/network) with exponential backoff and
  honours ``Retry-After``;
- writes every page to a raw cache before moving on, so an interrupted run can
  resume without re-requesting pages;
- never throws away the raw response, which keeps the later feature build
  reproducible.

Usage::

    python3 tools/recommendations/fetch_anilist.py \
        --cache-dir .cache/anilist-raw --max-items 5000
"""

from __future__ import annotations

import argparse
import json
import os
import random
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

DEFAULT_URL = "https://graphql.anilist.co"
DEFAULT_USER_AGENT = "MangaCount-ETL/1.0 (+https://github.com/Lubonch/MangaCount)"
PER_PAGE = 50
DEFAULT_MAX_ITEMS = 5000
# AniList rejects any request that reaches past 5000 entries
# ("Page depth exceeds maximum allowed for API requests (5000 entries)"),
# so a single popularity-ordered walk tops out at 5000 works with perPage 50.
DEFAULT_PAGE_DEPTH_LIMIT = 5000

PAGE_QUERY = """
query ($page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    pageInfo { total currentPage lastPage hasNextPage perPage }
    media(type: MANGA, sort: POPULARITY_DESC) {
      id
      title { romaji english native }
      synonyms
      genres
      tags { name rank isGeneralSpoiler isMediaSpoiler }
      popularity
      volumes
      isAdult
      countryOfOrigin
      status
    }
  }
}
""".strip()

DEMOGRAPHIC_TAGS = {
    "shounen": "Shounen",
    "shonen": "Shounen",
    "seinen": "Seinen",
    "shoujo": "Shoujo",
    "shojo": "Shoujo",
    "josei": "Josei",
    "kids": "Kids",
}


class AniListError(RuntimeError):
    """Raised when AniList returns an unrecoverable response."""


@dataclass
class PageResult:
    """A single GraphQL page plus the transport status."""

    data: Dict[str, Any]
    status_code: int


def request_page(
    url: str,
    payload: Dict[str, Any],
    *,
    timeout: float = 30.0,
    user_agent: str = DEFAULT_USER_AGENT,
) -> Tuple[int, str, Dict[str, str]]:
    """POST a GraphQL payload and return ``(status, body, headers)``.

    Kept as a module-level function so tests can inject a fake transport and
    never touch the network.
    """

    import requests  # imported lazily so the rest of the ETL has no hard dep

    response = requests.post(
        url,
        json=payload,
        timeout=timeout,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": user_agent,
        },
    )
    return response.status_code, response.text, dict(response.headers)


def backoff_delay(attempt: int, base_delay: float, max_delay: float = 60.0) -> float:
    """Exponential backoff with a little jitter to avoid thundering herds."""

    raw = min(base_delay * (2 ** attempt), max_delay)
    return raw + random.uniform(0.0, base_delay * 0.25)


def _retry_after_seconds(headers: Dict[str, str]) -> Optional[float]:
    value = None
    for key, header_value in headers.items():
        if key.lower() == "retry-after":
            value = header_value
            break
    if value is None:
        return None
    try:
        return max(0.0, float(value))
    except (TypeError, ValueError):
        return None


def fetch_page(
    page: int,
    per_page: int = PER_PAGE,
    *,
    url: str = DEFAULT_URL,
    request_fn: Callable[..., Tuple[int, str, Dict[str, str]]] = request_page,
    sleep_fn: Callable[[float], None] = time.sleep,
    max_retries: int = 6,
    base_delay: float = 1.0,
) -> Dict[str, Any]:
    """Fetch one page, retrying transient errors with backoff."""

    payload = {"query": PAGE_QUERY, "variables": {"page": page, "perPage": per_page}}
    attempt = 0
    while True:
        try:
            status, body, headers = request_fn(url, payload)
        except Exception as exc:  # network error: retry
            if attempt >= max_retries:
                raise AniListError(f"page {page}: transport error: {exc}") from exc
            sleep_fn(backoff_delay(attempt, base_delay))
            attempt += 1
            continue

        if status == 200:
            try:
                data = json.loads(body)
            except json.JSONDecodeError as exc:
                raise AniListError(f"page {page}: invalid JSON response") from exc
            if data.get("errors"):
                raise AniListError(f"page {page}: AniList errors: {data['errors']}")
            return data

        retryable = status == 429 or 500 <= status < 600
        if not retryable:
            raise AniListError(f"page {page}: HTTP {status}: {body[:200]}")
        if attempt >= max_retries:
            raise AniListError(f"page {page}: HTTP {status} after {attempt} retries")

        retry_after = _retry_after_seconds(headers)
        delay = retry_after if retry_after is not None else backoff_delay(attempt, base_delay)
        sleep_fn(delay)
        attempt += 1


class RawCache:
    """One JSON file per raw AniList page, written atomically."""

    def __init__(self, directory: os.PathLike | str):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)

    def page_path(self, page: int) -> Path:
        return self.directory / f"page-{page:04d}.json"

    def has(self, page: int) -> bool:
        path = self.page_path(page)
        if not path.exists():
            return False
        try:
            self.read(page)
            return True
        except (OSError, json.JSONDecodeError):
            return False

    def read(self, page: int) -> Dict[str, Any]:
        with self.page_path(page).open("r", encoding="utf-8") as handle:
            return json.load(handle)

    def write(self, page: int, payload: Dict[str, Any]) -> None:
        path = self.page_path(page)
        tmp = path.with_suffix(".json.tmp")
        with tmp.open("w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, sort_keys=True)
            handle.write("\n")
        os.replace(tmp, path)


def extract_media(payload: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Return the media list from a raw page payload (tolerates bad shapes)."""

    page = ((payload or {}).get("data") or {}).get("Page") or {}
    media = page.get("media") or []
    return [item for item in media if isinstance(item, dict) and item.get("id") is not None]


def extract_page_info(payload: Dict[str, Any]) -> Dict[str, Any]:
    page = ((payload or {}).get("data") or {}).get("Page") or {}
    return page.get("pageInfo") or {}


def fetch_all_pages(
    cache: RawCache,
    *,
    per_page: int = PER_PAGE,
    max_items: Optional[int] = None,
    max_pages: Optional[int] = None,
    page_depth_limit: int = DEFAULT_PAGE_DEPTH_LIMIT,
    delay: float = 0.7,
    request_fn: Callable[..., Tuple[int, str, Dict[str, str]]] = request_page,
    sleep_fn: Callable[[float], None] = time.sleep,
    log: Callable[[str], None] = lambda message: print(message, file=sys.stderr),
) -> List[Dict[str, Any]]:
    """Walk AniList pages, caching raw responses and resuming from disk.

    Cached pages are read without sleeping or re-requesting. A new page is
    fetched, written, then followed by ``delay`` seconds to stay under the
    AniList rate limit. Walking stops at ``page_depth_limit`` entries because
    AniList rejects deeper ``Page`` requests.
    """

    items: List[Dict[str, Any]] = []
    page = 1
    while True:
        if max_pages is not None and page > max_pages:
            break
        if page_depth_limit and page * per_page > max(page_depth_limit, per_page):
            log(f"page {page}: reached AniList page-depth limit ({page_depth_limit} entries)")
            break
        if cache.has(page):
            payload = cache.read(page)
            log(f"page {page}: cache hit")
        else:
            try:
                payload = fetch_page(page, per_page, request_fn=request_fn, sleep_fn=sleep_fn)
            except AniListError as exc:
                if "Page depth exceeds" in str(exc):
                    log(f"page {page}: {exc}; stopping")
                    break
                raise
            cache.write(page, payload)
            log(f"page {page}: fetched {len(extract_media(payload))} media")
            if delay > 0:
                sleep_fn(delay)

        items.extend(extract_media(payload))
        if max_items is not None and len(items) >= max_items:
            items = items[:max_items]
            break
        if not extract_page_info(payload).get("hasNextPage"):
            break
        page += 1

    return items


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Fetch AniList manga into a raw cache.")
    parser.add_argument("--cache-dir", default=".cache/anilist-raw", help="raw page cache directory")
    parser.add_argument("--per-page", type=int, default=PER_PAGE)
    parser.add_argument("--max-items", type=int, default=DEFAULT_MAX_ITEMS)
    parser.add_argument("--max-pages", type=int, default=None)
    parser.add_argument(
        "--page-depth-limit",
        type=int,
        default=DEFAULT_PAGE_DEPTH_LIMIT,
        help="entries reachable by a single Page walk (AniList cap)",
    )
    parser.add_argument("--delay", type=float, default=0.7, help="seconds between real requests")
    args = parser.parse_args(argv)

    cache = RawCache(args.cache_dir)
    media = fetch_all_pages(
        cache,
        per_page=args.per_page,
        max_items=args.max_items,
        max_pages=args.max_pages,
        page_depth_limit=args.page_depth_limit,
        delay=args.delay,
    )
    print(f"fetched {len(media)} media into {cache.directory}")
    return 0


if __name__ == "__main__":  # pragma: no cover - CLI entry point
    raise SystemExit(main())
