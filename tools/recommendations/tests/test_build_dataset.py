import gzip
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
TOOLS_DIR = TESTS_DIR.parent
REPO_ROOT = TOOLS_DIR.parents[1]
FIXTURES = TESTS_DIR / "fixtures" / "anilist_pages"
COMMITTED_DATASET_DIR = REPO_ROOT / "shared" / "recommendations" / "dataset"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import build_dataset  # noqa: E402

# Guardrail: a fixture dataset is tiny, so anything above this means the sparse
# representation regressed into dense arrays or unpruned vocabulary.
MAX_FIXTURE_BYTES = 32 * 1024
# The committed dataset may be regenerated at up to the default top-N.
MAX_COMMITTED_BYTES = 24 * 1024 * 1024
FIXED_GENERATED_AT = "2026-12-04T00:00:00Z"


def load_media():
    return build_dataset.load_raw_media(FIXTURES)


class SelectTopNTests(unittest.TestCase):
    def test_selects_by_popularity_and_deduplicates(self):
        media = load_media()
        media.append(dict(media[0]))  # duplicate id
        selected = build_dataset.select_top_n(media, 3)
        self.assertEqual([item["id"] for item in selected], [30005, 30002, 30001])

    def test_select_top_n_keeps_all_when_limit_is_high(self):
        self.assertEqual(len(build_dataset.select_top_n(load_media(), 100)), 6)


class BuildDatasetTests(unittest.TestCase):
    def test_dataset_shape_is_sparse(self):
        dataset = build_dataset.build_dataset(
            load_media(),
            top_n=3,
            max_terms=50,
            generated_at=FIXED_GENERATED_AT,
        )
        self.assertEqual(dataset["version"], 1)
        self.assertEqual(dataset["generatedAt"], FIXED_GENERATED_AT)
        self.assertEqual(dataset["anilistSnapshot"], FIXED_GENERATED_AT[:10])
        self.assertEqual(len(dataset["items"]), 3)
        self.assertEqual(len(dataset["vocabulary"]), len(dataset["idf"]))
        for item in dataset["items"]:
            self.assertIsInstance(item["vector"], dict)
            self.assertNotIsInstance(item["vector"], list)
            self.assertGreater(len(item["vector"]), 0)
        self.assertEqual(build_dataset.validate_dataset(dataset), [])

    def test_vocabulary_never_exceeds_configured_cap(self):
        dataset = build_dataset.build_dataset(
            load_media(), top_n=100, max_terms=2, generated_at=FIXED_GENERATED_AT
        )
        self.assertLessEqual(len(dataset["vocabulary"]), 2)


class WriteDatasetTests(unittest.TestCase):
    def test_write_is_deterministic_and_manifest_matches(self):
        dataset = build_dataset.build_dataset(
            load_media(), top_n=6, max_terms=50, generated_at=FIXED_GENERATED_AT
        )
        with tempfile.TemporaryDirectory() as first, tempfile.TemporaryDirectory() as second:
            manifest_one = build_dataset.write_dataset(dataset, first)
            manifest_two = build_dataset.write_dataset(dataset, second)
            first_bytes = (Path(first) / build_dataset.DATASET_FILENAME).read_bytes()
            second_bytes = (Path(second) / build_dataset.DATASET_FILENAME).read_bytes()
            self.assertEqual(first_bytes, second_bytes)
            self.assertEqual(manifest_one, manifest_two)

        sha = hashlib.sha256(first_bytes).hexdigest()
        self.assertEqual(manifest_one["sha256"], sha)
        self.assertEqual(manifest_one["count"], 6)
        self.assertEqual(manifest_one["vocabSize"], len(dataset["vocabulary"]))
        self.assertGreater(manifest_one["bytes"], 0)

    def test_written_files_validate(self):
        dataset = build_dataset.build_dataset(
            load_media(), top_n=6, max_terms=50, generated_at=FIXED_GENERATED_AT
        )
        with tempfile.TemporaryDirectory() as tmp:
            build_dataset.write_dataset(dataset, tmp)
            errors = build_dataset.validate_files(
                Path(tmp) / build_dataset.DATASET_FILENAME,
                Path(tmp) / build_dataset.MANIFEST_FILENAME,
            )
        self.assertEqual(errors, [])

    def test_manifest_detects_corruption(self):
        dataset = build_dataset.build_dataset(
            load_media(), top_n=6, max_terms=50, generated_at=FIXED_GENERATED_AT
        )
        with tempfile.TemporaryDirectory() as tmp:
            build_dataset.write_dataset(dataset, tmp)
            dataset_path = Path(tmp) / build_dataset.DATASET_FILENAME
            dataset_path.write_bytes(dataset_path.read_bytes() + b"\0")
            errors = build_dataset.validate_files(
                dataset_path,
                Path(tmp) / build_dataset.MANIFEST_FILENAME,
            )
        self.assertIn("sha256 mismatch", errors)


class FixtureSizeTests(unittest.TestCase):
    def test_fixture_dataset_stays_under_budget(self):
        dataset = build_dataset.build_dataset(
            load_media(), top_n=build_dataset.DEFAULT_TOP_N, max_terms=1500, generated_at=FIXED_GENERATED_AT
        )
        payload = build_dataset.encode_dataset(dataset)
        self.assertLess(
            len(payload),
            MAX_FIXTURE_BYTES,
            f"fixture dataset is {len(payload)} bytes; the sparse budget is {MAX_FIXTURE_BYTES}",
        )


class ValidationTests(unittest.TestCase):
    def test_rejects_dense_or_negative_vectors(self):
        dataset = build_dataset.build_dataset(
            load_media(), top_n=6, max_terms=50, generated_at=FIXED_GENERATED_AT
        )
        dataset["items"][0]["vector"] = [0.1, 0.2]
        dataset["items"][1]["vector"] = {"0": -1}
        errors = build_dataset.validate_dataset(dataset)
        self.assertTrue(any("sparse object" in error for error in errors))
        self.assertTrue(any("invalid weight" in error for error in errors))

    def test_rejects_index_out_of_range(self):
        dataset = build_dataset.build_dataset(
            load_media(), top_n=6, max_terms=50, generated_at=FIXED_GENERATED_AT
        )
        dataset["items"][0]["vector"] = {str(len(dataset["vocabulary"]) + 5): 1.0}
        errors = build_dataset.validate_dataset(dataset)
        self.assertTrue(any("out of range" in error for error in errors))

    def test_rejects_duplicate_vocabulary_terms(self):
        dataset = build_dataset.build_dataset(
            load_media(), top_n=6, max_terms=50, generated_at=FIXED_GENERATED_AT
        )
        dataset["vocabulary"][1] = dataset["vocabulary"][0]
        errors = build_dataset.validate_dataset(dataset)
        self.assertTrue(any("duplicate term" in error for error in errors))

    def test_rejects_non_finite_or_non_positive_idf(self):
        dataset = build_dataset.build_dataset(
            load_media(), top_n=6, max_terms=50, generated_at=FIXED_GENERATED_AT
        )
        dataset["idf"][0] = float("nan")
        dataset["idf"][1] = 0
        dataset["idf"][2] = -1.5
        errors = build_dataset.validate_dataset(dataset)
        self.assertTrue(any("idf[0]" in error for error in errors))
        self.assertTrue(any("idf[1]" in error for error in errors))
        self.assertTrue(any("idf[2]" in error for error in errors))
        self.assertFalse(any("inf" in error and "idf" not in error for error in errors))


class CommittedDatasetTests(unittest.TestCase):
    def test_committed_dataset_is_valid_and_within_budget_if_present(self):
        dataset_path = COMMITTED_DATASET_DIR / build_dataset.DATASET_FILENAME
        manifest_path = COMMITTED_DATASET_DIR / build_dataset.MANIFEST_FILENAME
        if not dataset_path.exists() or not manifest_path.exists():
            self.skipTest("committed dataset not generated yet")
        errors = build_dataset.validate_files(dataset_path, manifest_path)
        self.assertEqual(errors, [])
        self.assertLessEqual(dataset_path.stat().st_size, MAX_COMMITTED_BYTES)
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertGreater(manifest["count"], 0)
        with gzip.open(dataset_path, "rt", encoding="utf-8") as handle:
            dataset = json.load(handle)
        self.assertEqual(len(dataset["items"]), manifest["count"])


if __name__ == "__main__":
    unittest.main()
