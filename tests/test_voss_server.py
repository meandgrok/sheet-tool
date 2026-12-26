import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "prod" / "sht_sys"))
import server as S  # noqa: E402


class VossLedgerServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.orig_store = S.STORE
        self.orig_sheets = S.SHEETS
        self.orig_widths = S.WIDTHS
        self.orig_place = S.PLACE
        S.STORE = base
        S.SHEETS = base / "sheets"
        S.WIDTHS = base / "widths"
        S.PLACE = base / "place.cfg"
        S.SHEETS.mkdir(parents=True, exist_ok=True)

    def tearDown(self):
        S.STORE = self.orig_store
        S.SHEETS = self.orig_sheets
        S.WIDTHS = self.orig_widths
        S.PLACE = self.orig_place
        self.tmp.cleanup()

    def test_tree_folder_rename_meta_duplicate_delete_restore(self):
        f1 = S.new_folder("sht-sheets", "", "AIDM Tuning")
        self.assertTrue(f1["ok"])
        s1 = S.new_sheet("sht-sheets", f1["rel"], "Emotion Weights", "Emotion,Base Wt\nCuriosity,1.2\n")
        self.assertTrue(s1["ok"])

        tree = S.tree_view("sht-sheets")
        self.assertTrue(tree["ok"])
        self.assertEqual(tree["totalSheets"], 1)
        self.assertEqual(len(tree["folders"]), 1)
        self.assertEqual(tree["folders"][0]["tab"], "marigold")

        # Change folder tab color & collapse
        m = S.set_folder_meta("sht-sheets", f1["rel"], "sage", True, None)
        self.assertTrue(m["ok"])
        tree2 = S.tree_view("sht-sheets")
        self.assertEqual(tree2["folders"][0]["tab"], "sage")
        self.assertTrue(tree2["folders"][0]["collapsed"])

        # Duplicate sheet
        dup = S.duplicate_sheet("sht-sheets", s1["rel"])
        self.assertTrue(dup["ok"])
        self.assertIn("copy", dup["title"].lower())

        # Rename folder
        ren = S.rename_folder("sht-sheets", f1["rel"], "Game Tuning")
        self.assertTrue(ren["ok"])
        self.assertEqual(ren["name"], "Game Tuning")
        tree3 = S.tree_view("sht-sheets")
        self.assertEqual(tree3["folders"][0]["name"], "Game Tuning")
        self.assertEqual(tree3["folders"][0]["tab"], "sage")
        self.assertEqual(len(tree3["folders"][0]["sheets"]), 2)

        # Delete folder with mode=unfile moves sheets to Unfiled
        d = S.delete_folder("sht-sheets", ren["rel"], "unfile")
        self.assertTrue(d["ok"])
        self.assertEqual(len(d["moved"]), 2)
        tree4 = S.tree_view("sht-sheets")
        self.assertEqual(len(tree4["folders"]), 0)
        self.assertEqual(len(tree4["unfiled"]), 2)

        # Delete a sheet and restore from trash
        del_s = S.delete_sheet("sht-sheets", tree4["unfiled"][0]["rel"])
        self.assertTrue(del_s["ok"])
        rest = S.restore_item("sht-sheets", del_s["trash"], "", "Restored Sheet")
        self.assertTrue(rest["ok"])
        self.assertEqual(rest["title"], "Restored Sheet")


if __name__ == "__main__":
    unittest.main()
