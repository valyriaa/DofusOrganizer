"""Regression checks for both observed Unity map asset layouts."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "diagnostics" / "il2cpp-map" / "extract_maps.py"
spec = importlib.util.spec_from_file_location("map_extractor", SCRIPT)
extractor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(extractor)


class ExtractionTests(unittest.TestCase):
    def test_dofus_unity_version_is_configured_by_default(self):
        self.assertEqual(extractor.configure_unity_version(None), "6000.3.16f1")
        self.assertEqual(extractor.UnityPy.config.FALLBACK_UNITY_VERSION, "6000.3.16f1")
        self.assertEqual(extractor.configure_unity_version("6000.2.10f1"), "6000.2.10f1")

    def test_direct_and_nested_assets_keep_their_original_layout(self):
        direct = {"id": 7, "m_Name": "map_7", "cellsData": [{"cellNumber": 0, "mov": 1}]}
        nested = {"m_Name": "map_8", "mapData": {"cellsData": [{"cellNumber": 0, "mov": 0}]}}
        self.assertIs(extractor.validate_map_data(direct, 7), direct)
        self.assertIs(extractor.validate_map_data(nested, 8), nested)
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "8.json"
            self.assertEqual(extractor.store_map(target, nested)[0], "written")
            self.assertEqual(json.loads(target.read_text(encoding="utf-8")), nested)
            self.assertEqual(extractor.store_map(target, nested)[0], "identical")
            with self.assertRaisesRegex(ValueError, "differs"):
                extractor.store_map(target, direct)
            self.assertEqual(json.loads(target.read_text(encoding="utf-8")), nested)

    def test_mismatched_identity_and_missing_cells_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "does not match"):
            extractor.validate_map_data({"id": 9, "cellsData": []}, 7)
        with self.assertRaisesRegex(ValueError, "no matching"):
            extractor.validate_map_data({"m_Name": "map_9", "mapData": {"cellsData": []}}, 7)
        with self.assertRaisesRegex(ValueError, "missing"):
            extractor.validate_map_data({"m_Name": "map_7", "mapData": {}}, 7)


if __name__ == "__main__":
    unittest.main()
