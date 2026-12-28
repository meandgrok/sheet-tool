import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "prod" / "sht_sys"))
import server as S  # noqa: E402


class SheetNotesPersistTests(unittest.TestCase):
    """Whole-sheet notes (restored 20261227) are written to the .md sidecar and read back on reload."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.orig = (S.STORE, S.SHEETS, S.WIDTHS, S.PLACE)
        S.STORE = base
        S.SHEETS = base / "sheets"
        S.WIDTHS = base / "widths"
        S.PLACE = base / "place.cfg"
        S.SHEETS.mkdir(parents=True, exist_ok=True)

    def tearDown(self):
        S.STORE, S.SHEETS, S.WIDTHS, S.PLACE = self.orig
        self.tmp.cleanup()

    def test_whole_sheet_notes_survive_save_and_reload(self):
        made = S.new_sheet("sht-sheets", "", "Harbor Ledger", "Item,Qty\nRope,3\n")
        self.assertTrue(made["ok"])
        rel = made["rel"]
        opened = S.open_sheet("sht-sheets", rel)
        notes = "---\nsheet: cc.sht\n---\n\n# Harbor ledger\n\nCounted on **Sunday**.\n\n- Rope reordered\n"
        saved = S.save_sheet("sht-sheets", rel, "Item,Qty\nRope,3\n", notes, opened.get("rev"))
        self.assertTrue(saved["ok"], saved)
        self.assertEqual(saved["notes_state"], "ours")

        sidecar = (S.SHEETS / "Harbor Ledger.md").read_text(encoding="utf-8")
        self.assertIn("# Harbor ledger", sidecar)
        self.assertIn("**Sunday**", sidecar)

        # "reload": read the sheet again the way the page does when it opens
        again = S.open_sheet("sht-sheets", rel)
        self.assertEqual(again["notes_state"], "ours")
        self.assertIn("# Harbor ledger", again["notes"])
        self.assertIn("- Rope reordered", again["notes"])

        # editing the notes again replaces them, and the CSV is untouched
        notes2 = notes.replace("Rope reordered", "Rope reordered twice")
        self.assertTrue(S.save_sheet("sht-sheets", rel, "Item,Qty\nRope,3\n", notes2, again.get("rev"))["ok"])
        src = S.SheetSource(S.SHEETS / "Harbor Ledger.csv")
        self.assertIn("Rope reordered twice", src.read()["notes"])
        self.assertEqual((S.SHEETS / "Harbor Ledger.csv").read_text(encoding="utf-8"), "Item,Qty\nRope,3\n")


if __name__ == "__main__":
    unittest.main()
