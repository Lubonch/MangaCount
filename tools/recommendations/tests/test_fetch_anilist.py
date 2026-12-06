import sys
import unittest
from pathlib import Path

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "anilist_pages"
TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import fetch_anilist  # noqa: E402


def load_page(filename):
    import json

    return json.loads((FIXTURES / filename).read_text(encoding="utf-8"))


class ExtractTests(unittest.TestCase):
    def test_extract_media_and_page_info(self):
        payload = load_page("page-1.json")
        media = fetch_anilist.extract_media(payload)
        page_info = fetch_anilist.extract_page_info(payload)
        self.assertEqual(len(media), 4)
        self.assertTrue(page_info["hasNextPage"])
        self.assertEqual(page_info["currentPage"], 1)

    def test_extract_media_tolerates_bad_shapes(self):
        self.assertEqual(fetch_anilist.extract_media({}), [])
        self.assertEqual(fetch_anilist.extract_media({"data": {"Page": {"media": [None, {"x": 1}]}}}), [])
        self.assertEqual(fetch_anilist.extract_page_info({}), {})


class FetchPageTests(unittest.TestCase):
    def test_retries_429_then_succeeds(self):
        payload = load_page("page-1.json")
        responses = [(429, "", {"Retry-After": "0"}), (200, __import__("json").dumps(payload), {})]
        sleeps = []

        def request_fn(_url, _payload):
            return responses.pop(0)

        result = fetch_anilist.fetch_page(1, request_fn=request_fn, sleep_fn=sleeps.append)
        self.assertIn("data", result)
        self.assertEqual(len(sleeps), 1)

    def test_retries_network_error(self):
        payload = load_page("page-2.json")
        calls = {"count": 0}

        def request_fn(_url, _payload):
            calls["count"] += 1
            if calls["count"] == 1:
                raise OSError("boom")
            return 200, __import__("json").dumps(payload), {}

        result = fetch_anilist.fetch_page(2, request_fn=request_fn, sleep_fn=lambda _s: None)
        self.assertEqual(len(fetch_anilist.extract_media(result)), 2)
        self.assertEqual(calls["count"], 2)

    def test_non_retryable_status_raises(self):
        with self.assertRaises(fetch_anilist.AniListError):
            fetch_anilist.fetch_page(
                1,
                request_fn=lambda _u, _p: (400, "bad", {}),
                sleep_fn=lambda _s: None,
            )

    def test_graphql_errors_raise(self):
        body = '{"errors": [{"message": "nope"}]}'
        with self.assertRaises(fetch_anilist.AniListError):
            fetch_anilist.fetch_page(
                1,
                request_fn=lambda _u, _p: (200, body, {}),
                sleep_fn=lambda _s: None,
            )

    def test_backoff_delay_grows_and_is_capped(self):
        delays = [fetch_anilist.backoff_delay(attempt, 1.0) for attempt in range(4)]
        self.assertLess(delays[0], delays[2])
        self.assertLessEqual(fetch_anilist.backoff_delay(20, 1.0), 60.0 + 0.25)


class FetchAllPaginationTests(unittest.TestCase):
    def test_paginates_and_resumes_from_cache(self):
        import tempfile

        page_one = load_page("page-1.json")
        page_two = load_page("page-2.json")
        pages = {1: page_one, 2: page_two}
        calls = []

        def request_fn(_url, payload):
            page = payload["variables"]["page"]
            calls.append(page)
            return 200, __import__("json").dumps(pages[page]), {}

        with tempfile.TemporaryDirectory() as tmp:
            cache = fetch_anilist.RawCache(tmp)
            media = fetch_anilist.fetch_all_pages(
                cache,
                max_items=50,
                delay=0,
                request_fn=request_fn,
                sleep_fn=lambda _s: None,
                log=lambda _m: None,
            )
            self.assertEqual(len(media), 6)
            self.assertEqual(calls, [1, 2])
            self.assertTrue(cache.has(1) and cache.has(2))

            # Second run must be served entirely from the cache.
            calls.clear()
            resumed = fetch_anilist.fetch_all_pages(
                cache,
                max_items=50,
                delay=0,
                request_fn=request_fn,
                sleep_fn=lambda _s: None,
                log=lambda _m: None,
            )
            self.assertEqual(len(resumed), 6)
            self.assertEqual(calls, [])

    def test_max_items_stops_early(self):
        import tempfile

        page_one = load_page("page-1.json")
        calls = []

        def request_fn(_url, payload):
            calls.append(payload["variables"]["page"])
            return 200, __import__("json").dumps(page_one), {}

        with tempfile.TemporaryDirectory() as tmp:
            media = fetch_anilist.fetch_all_pages(
                fetch_anilist.RawCache(tmp),
                max_items=2,
                delay=0,
                request_fn=request_fn,
                sleep_fn=lambda _s: None,
                log=lambda _m: None,
            )
        self.assertEqual(len(media), 2)
        self.assertEqual(calls, [1])


if __name__ == "__main__":
    unittest.main()
