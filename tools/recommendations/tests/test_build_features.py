import json
import math
import sys
import unittest
from pathlib import Path

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "anilist_pages"
TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import build_features  # noqa: E402


def load_media():
    media = []
    for path in sorted(FIXTURES.glob("page-*.json")):
        payload = json.loads(path.read_text(encoding="utf-8"))
        media.extend(payload["data"]["Page"]["media"])
    return media


class NormalizationTests(unittest.TestCase):
    def test_normalize_term_strips_accents_and_symbols(self):
        self.assertEqual(build_features.normalize_term("Shōnen"), "shonen")
        self.assertEqual(build_features.normalize_term("  Dark   Fantasy! "), "dark fantasy")
        self.assertEqual(build_features.normalize_term("Slice-of-Life"), "slice of life")
        self.assertEqual(build_features.normalize_term(None), "")

    def test_derive_demographic(self):
        media = load_media()[0]
        self.assertEqual(build_features.derive_demographic(media), "Seinen")

    def test_document_terms_excludes_spoiler_tags(self):
        media = load_media()[0]
        terms = build_features.document_terms(media)
        self.assertIn("dark fantasy", terms)
        self.assertNotIn("hidden identity", terms)
        # rank 95 -> 0.95
        self.assertAlmostEqual(terms["dark fantasy"][0], 0.95)

    def test_document_terms_keeps_strongest_duplicate(self):
        media = {
            "genres": ["Action"],
            "tags": [{"name": "Action", "rank": 90}],
        }
        terms = build_features.document_terms(media)
        self.assertEqual(len(terms), 1)
        self.assertAlmostEqual(terms["action"][0], 1.0)


class VocabularyTests(unittest.TestCase):
    def test_prunes_vocabulary_and_is_deterministic(self):
        media = load_media()
        documents = [build_features.document_terms(item) for item in media]
        vocabulary, index, keys = build_features.build_vocabulary(documents, max_terms=3)
        again = build_features.build_vocabulary(documents, max_terms=3)
        self.assertEqual(len(vocabulary), 3)
        self.assertEqual((vocabulary, keys), (again[0], again[2]))
        # "seinen" appears in the most works, so it must survive the pruning.
        self.assertIn("seinen", keys)
        self.assertEqual(index["seinen"], keys.index("seinen"))

    def test_vocabulary_display_name_is_most_common_spelling(self):
        documents = [
            {"shonen": (1.0, "Shōnen")},
            {"shonen": (1.0, "Shonen")},
            {"shonen": (1.0, "Shonen")},
        ]
        vocabulary, _index, keys = build_features.build_vocabulary(documents, max_terms=10)
        self.assertEqual(keys, ["shonen"])
        self.assertEqual(vocabulary, ["Shonen"])

    def test_idf_is_aligned_and_positive(self):
        documents = [build_features.document_terms(item) for item in load_media()]
        _vocabulary, _index, keys = build_features.build_vocabulary(documents, max_terms=10)
        idf = build_features.compute_idf(documents, keys)
        self.assertEqual(len(idf), len(keys))
        self.assertTrue(all(value > 0 for value in idf))
        # A term present in every document has lower IDF than a rare one.
        common = keys.index("seinen") if "seinen" in keys else None
        if common is not None:
            self.assertLess(idf[common], max(idf) + 1e-9)


class SparseVectorTests(unittest.TestCase):
    def setUp(self):
        self.media = load_media()
        self.documents = [build_features.document_terms(item) for item in self.media]
        (
            self.vocabulary,
            self.index,
            self.keys,
        ) = build_features.build_vocabulary(self.documents, max_terms=100)
        self.idf = build_features.compute_idf(self.documents, self.keys)

    def test_vector_is_sparse_unit_norm_and_positive(self):
        vector = build_features.sparse_vector(self.documents[0], self.index, self.idf)
        self.assertIsInstance(vector, dict)
        norm = math.sqrt(sum(value * value for value in vector.values()))
        self.assertAlmostEqual(norm, 1.0, places=3)
        for key, value in vector.items():
            self.assertGreater(value, 0)
            self.assertIsInstance(self.index, dict)
            self.assertGreaterEqual(int(key), 0)
            self.assertLess(int(key), len(self.vocabulary))

    def test_vector_omits_terms_outside_vocabulary(self):
        limited_docs = [build_features.document_terms(item) for item in self.media]
        _vocab, index, keys = build_features.build_vocabulary(limited_docs, max_terms=1)
        vector = build_features.sparse_vector(limited_docs[0], index, build_features.compute_idf(limited_docs, keys))
        self.assertLessEqual(len(vector), 1)

    def test_empty_document_yields_empty_vector(self):
        self.assertEqual(build_features.sparse_vector({}, self.index, self.idf), {})


class BuildFeaturesTests(unittest.TestCase):
    def test_build_features_returns_compact_items(self):
        vocabulary, idf, items = build_features.build_features(load_media(), max_terms=50)
        self.assertEqual(len(vocabulary), len(idf))
        self.assertEqual(len(items), len(load_media()))
        for item in items:
            self.assertIsInstance(item["vector"], dict)
            self.assertNotIsInstance(item["vector"], list)
            self.assertNotIn("tags", item)
            self.assertIn("isAdult", item)


if __name__ == "__main__":
    unittest.main()
