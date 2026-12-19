"""SHEET (working name) · cc.sht server tests.

Scratch only: a temp store and a temp connections list. Binds 127.0.0.1 on a
free scratch port. Never reads the real File Cabinet list or her sheets.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
SYS = HERE.parent / "prod" / "sht_sys"
_TMP = tempfile.TemporaryDirectory()
SCRATCH = Path(_TMP.name)
os.environ["SHT_STORE"] = str(SCRATCH / "store")
os.environ["SHT_CONNECTORS"] = str(SCRATCH / "no-connectors.yaml")  # missing on purpose: own folder only
if str(SYS) not in sys.path:
    sys.path.insert(0, str(SYS))

import server as S  # noqa: E402


class SheetServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        S.SHEETS.mkdir(parents=True, exist_ok=True)
        cls.httpd = S.ThreadingHTTPServer(("127.0.0.1", 0), S.Handler)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def call(self, path: str, body: dict | None = None) -> tuple[int, dict]:
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def rev(self, rel: str, c: str | None = None) -> str:
        c = c or S.OWN_CONN_ID
        code, res = self.call(f"/api/sheet?c={c}&rel={urllib.request.quote(rel)}")
        return res.get("rev", "")

    def test_store_is_scratch(self) -> None:
        self.assertTrue(str(S.SHEETS).startswith(str(SCRATCH)))
        self.assertEqual(S.PORT, int(os.environ.get("SHT_PORT", "43197")))

    def test_bind_loopback_only(self) -> None:
        self.assertEqual(S.bind_refusal("127.0.0.1"), "")
        self.assertIn("refusing", S.bind_refusal("0.0.0.0"))
        self.assertIn("refusing", S.bind_refusal("192.168.1.9"))

    def test_new_save_open_roundtrip(self) -> None:
        code, res = self.call("/api/new", {"c": S.OWN_CONN_ID, "folder": "", "name": "KPI test", "text": "A,B\n"})
        self.assertEqual(code, 200, res)
        self.assertEqual(res["kind"], "csv")
        self.assertEqual(res["notes_state"], "none")
        rel = res["rel"]
        csv = 'Game,Net\n"Wire, Garden",2960\n'
        notes = "---\nsheet: cc.sht\ncolumns:\n  - name: Game\n    type: text\n    width: 160\n    note: \"Cabinet name\"\n---\n\n# Week 12\n"
        code, res = self.call("/api/save", {"c": S.OWN_CONN_ID, "rel": rel, "text": csv, "notes": notes, "rev": self.rev(rel)})
        self.assertEqual(code, 200, res)
        self.assertEqual(res["notes_state"], "ours")
        data = (S.SHEETS / "KPI test.csv").read_bytes()
        self.assertEqual(data, csv.encode())
        self.assertNotIn(b"\r", data)
        self.assertFalse(data.startswith(b"\xef\xbb\xbf"))
        self.assertEqual((S.SHEETS / "KPI test.md").read_text(encoding="utf-8"), notes)
        code, res = self.call(f"/api/sheet?c={S.OWN_CONN_ID}&rel={urllib.request.quote(rel)}")
        self.assertEqual((code, res["text"], res["notes"]), (200, csv, notes))
        # a second New with the same name does not overwrite
        code, res2 = self.call("/api/new", {"c": S.OWN_CONN_ID, "folder": "", "name": "KPI test", "text": "x\n"})
        self.assertEqual(res2["rel"], "KPI test 2.csv")
        self.assertEqual((S.SHEETS / "KPI test.csv").read_bytes(), csv.encode())

    def test_foreign_md_is_never_written(self) -> None:
        (S.SHEETS / "mine.csv").write_text("a\n1\n", encoding="utf-8")
        (S.SHEETS / "mine.md").write_text("# somebody else's page\n", encoding="utf-8")
        code, res = self.call(f"/api/sheet?c={S.OWN_CONN_ID}&rel=mine.csv")
        self.assertEqual(res["notes_state"], "taken")
        self.assertIsNone(res["notes"])
        code, res = self.call("/api/save", {"c": S.OWN_CONN_ID, "rel": "mine.csv", "text": "a\n2\n", "notes": "---\nsheet: cc.sht\n---\n", "rev": self.rev("mine.csv")})
        self.assertEqual(res["notes_state"], "taken")
        self.assertEqual((S.SHEETS / "mine.md").read_text(encoding="utf-8"), "# somebody else's page\n")
        self.assertEqual((S.SHEETS / "mine.csv").read_text(encoding="utf-8"), "a\n2\n")

    def test_tsv_and_export(self) -> None:
        (S.SHEETS / "tab.tsv").write_text("a\tb\n1\t=A2*2\n", encoding="utf-8")
        code, res = self.call(f"/api/sheet?c={S.OWN_CONN_ID}&rel=tab.tsv")
        self.assertEqual(res["kind"], "tsv")
        code, res = self.call("/api/export", {"c": S.OWN_CONN_ID, "rel": "tab.tsv", "text": "a,b\n1,2\n"})
        self.assertEqual((code, res["file"]), (200, "tab.values.csv"))
        self.assertEqual((S.SHEETS / "tab.values.csv").read_text(encoding="utf-8"), "a,b\n1,2\n")
        # polish dec16: an export is not a sheet: not listed, not opened, not saved over as one
        code, res = self.call(f"/api/browse?c={S.OWN_CONN_ID}&rel=")
        self.assertNotIn("tab.values", [e["name"] for e in res["entries"]])
        self.assertIn("tab", [e["name"] for e in res["entries"]])
        code, res = self.call(f"/api/sheet?c={S.OWN_CONN_ID}&rel=tab.values.csv")
        self.assertEqual(code, 400)
        code, res = self.call("/api/save", {"c": S.OWN_CONN_ID, "rel": "tab.values.csv", "text": "x\n"})
        self.assertEqual(code, 400)
        self.assertEqual((S.SHEETS / "tab.values.csv").read_text(encoding="utf-8"), "a,b\n1,2\n")
        code, res = self.call("/api/new", {"c": S.OWN_CONN_ID, "folder": "", "name": "sneaky.values", "text": "a\n"})
        self.assertEqual(code, 400)
        self.assertFalse((S.SHEETS / "sneaky.values.csv").exists())

    def test_rename_move_delete_folder(self) -> None:
        # batch dec16: a sheet travels with its own .md and its export; a foreign .md stays put
        own = S.OWN_CONN_ID
        code, res = self.call("/api/new", {"c": own, "folder": "", "name": "Trip", "text": "a,b\n1,2\n"})
        self.assertEqual(code, 200)
        md = "---\nsheet: cc.sht\ncolumns:\n  - name: a\n    type: number\n    width: 120\n    decimals: 1\n---\n\nhi\n"
        code, res = self.call("/api/save", {"c": own, "rel": "Trip.csv", "text": "a,b\n1,2\n", "notes": md, "rev": self.rev("Trip.csv")})
        self.call("/api/export", {"c": own, "rel": "Trip.csv", "text": "a,b\n1,2\n"})
        (S.SHEETS / "Other.csv").write_text("x\n", encoding="utf-8")
        code, res = self.call("/api/rename", {"c": own, "rel": "Trip.csv", "name": "Other"})
        self.assertEqual((code, res["rel"], res["title"]), (200, "Other 2.csv", "Other 2"), "a taken name becomes Name 2")
        for f in ("Other 2.csv", "Other 2.md", "Other 2.values.csv"):
            self.assertTrue((S.SHEETS / f).is_file(), f)
        self.assertFalse((S.SHEETS / "Trip.md").exists())
        code, res = self.call("/api/rename", {"c": own, "rel": "Other 2.csv", "name": "bad/name?"})
        self.assertEqual(code, 400)
        code, res = self.call("/api/folder", {"c": own, "folder": "", "name": "Trips"})
        self.assertEqual((code, res["rel"]), (200, "Trips"))
        code, res = self.call("/api/folder", {"c": own, "folder": "", "name": "Trips"})
        self.assertEqual(res["rel"], "Trips 2", "a taken folder name becomes Name 2")
        code, res = self.call("/api/folder", {"c": own, "folder": "", "name": ""})
        self.assertEqual(res["rel"], "Untitled folder")
        code, res = self.call("/api/move", {"c": own, "rel": "Other 2.csv", "folder": "Trips"})
        self.assertEqual((code, res["rel"]), (200, "Trips/Other 2.csv"))
        self.assertTrue((S.SHEETS / "Trips" / "Other 2.md").is_file())
        self.assertIn("decimals: 1", (S.SHEETS / "Trips" / "Other 2.md").read_text(encoding="utf-8"))
        code, res = self.call("/api/move", {"c": own, "rel": "Trips/Other 2.csv", "folder": "../.."})
        self.assertEqual(code, 400)
        code, res = self.call("/api/folders?c=" + own)
        self.assertEqual(res["folders"][0], "")
        self.assertIn("Trips", res["folders"])
        code, res = self.call(f"/api/browse?c={own}&rel=Trips")
        self.assertEqual([e["name"] for e in res["entries"]], ["Other 2"], "export stays hidden after a move")
        code, res = self.call("/api/delete", {"c": own, "rel": "Trips/Other 2.csv"})
        self.assertEqual(code, 200)
        self.assertEqual(list((S.SHEETS / "Trips").iterdir()), [])
        trashed = sorted(p.name for p in (S.SHEETS / ".sht-trash").iterdir())
        self.assertEqual(sorted(t for t in trashed if t.startswith("Other 2--")), [t for t in sorted(trashed) if t.startswith("Other 2--") and t.endswith((".csv", ".md", ".values.csv"))])
        self.assertEqual(len([t for t in trashed if t.startswith("Other 2--")]), 3, trashed)
        code, res = self.call(f"/api/browse?c={own}&rel=")
        self.assertNotIn(".sht-trash", [e["name"] for e in res["entries"]])
        # a .md SHEET did not write stays where it is
        (S.SHEETS / "Mine.csv").write_text("a\n", encoding="utf-8")
        (S.SHEETS / "Mine.md").write_text("# not ours\n", encoding="utf-8")
        code, res = self.call("/api/rename", {"c": own, "rel": "Mine.csv", "name": "Yours"})
        self.assertEqual(res["rel"], "Yours.csv")
        self.assertTrue((S.SHEETS / "Mine.md").is_file())
        self.assertFalse((S.SHEETS / "Yours.md").exists())

    def test_paths_stay_inside(self) -> None:
        for rel in ("../escape.csv", "..\\escape.csv", "C:/x.csv", "/etc/passwd"):
            code, res = self.call("/api/save", {"c": S.OWN_CONN_ID, "rel": rel, "text": "a\n"})
            self.assertEqual(code, 400, rel)
        self.assertFalse((S.SHEETS.parent / "escape.csv").exists())
        code, res = self.call("/api/save", {"c": S.OWN_CONN_ID, "rel": "notes.txt", "text": "a\n"})
        self.assertEqual(code, 400)
        code, res = self.call("/api/save", {"c": "nope", "rel": "a.csv", "text": "a\n"})
        self.assertEqual(code, 400)
        code, res = self.call("/api/new", {"c": S.OWN_CONN_ID, "folder": "", "name": "bad/name"})
        self.assertEqual(code, 400)

    def test_browse_lists_sheets_and_remembers(self) -> None:
        (S.SHEETS / "sub").mkdir(exist_ok=True)
        (S.SHEETS / "sub" / "deep.csv").write_text("a\n", encoding="utf-8")
        (S.SHEETS / "skip.txt").write_text("x", encoding="utf-8")
        code, res = self.call(f"/api/browse?c={S.OWN_CONN_ID}&rel=sub")
        self.assertEqual([e["name"] for e in res["entries"]], ["deep"])
        place = S.PLACE.read_text(encoding="utf-8")
        self.assertIn("folder=sub", place)
        self.assertFalse(place.lstrip().startswith("{"), "place is key=value, not json")
        code, res = self.call("/api/browse")
        self.assertEqual(res["connection"]["rel"], "sub")
        code, res = self.call(f"/api/browse?c={S.OWN_CONN_ID}&rel=")
        names = [e["name"] for e in res["entries"]]
        self.assertIn("sub", names)
        self.assertNotIn("skip", names)

    def test_static_and_no_source(self) -> None:
        with urllib.request.urlopen(self.base + "/") as r:
            html = r.read().decode()
        self.assertIn('data-rom="cc.sht"', html)
        self.assertIn("grid.js?v=", html)
        try:
            urllib.request.urlopen(self.base + "/server.py")
            self.fail("server source served")
        except urllib.error.HTTPError as e:
            self.assertEqual(e.code, 404)

    def test_source_is_the_only_path_rule(self) -> None:
        src = S.SheetSource(S.SHEETS / "x.csv")
        self.assertEqual(src.notes_path.name, "x.md")
        self.assertEqual(src.export_path().name, "x.values.csv")
        app = (SYS / "app.js").read_text(encoding="utf-8")
        grid = (SYS / "grid.js").read_text(encoding="utf-8")
        for ext in ('".csv"', '".tsv"', '".md"', "'.csv'", "'.md'"):
            self.assertNotIn(ext, app, "the page knows no file extensions")
            self.assertNotIn(ext, grid, "the model knows no file extensions")

    def test_stale_save_is_refused(self) -> None:
        # fixes dec16: the same sheet open twice; a save from the out-of-date copy is refused (409) and writes nothing
        own = S.OWN_CONN_ID
        code, res = self.call("/api/new", {"c": own, "folder": "", "name": "Two tabs", "text": "a,b\n1,2\n"})
        self.assertEqual(code, 200)
        rel = res["rel"]
        rev_a = res["rev"]
        self.assertTrue(rev_a)
        md = "---\nsheet: cc.sht\ncolumns:\n  - name: a\n    type: text\n    width: 120\n---\n\nnotes A\n"
        code, saved = self.call("/api/save", {"c": own, "rel": rel, "text": "a,b\nfrom A,2\n", "notes": md, "rev": rev_a})
        self.assertEqual(code, 200, saved)
        self.assertNotEqual(saved["rev"], rev_a, "a save returns the new rev")
        code, stale = self.call("/api/save", {"c": own, "rel": rel, "text": "a,b\nfrom B,2\n", "notes": md.replace("notes A", "notes B"), "rev": rev_a})
        self.assertEqual(code, 409, stale)
        self.assertTrue(stale["stale"])
        self.assertEqual((S.SHEETS / rel).read_text(encoding="utf-8"), "a,b\nfrom A,2\n", "the later stale save does not win")
        self.assertIn("notes A", (S.SHEETS / rel).with_suffix(".md").read_text(encoding="utf-8"))
        self.assertNotIn("notes B", (S.SHEETS / rel).with_suffix(".md").read_text(encoding="utf-8"))
        code, again = self.call("/api/save", {"c": own, "rel": rel, "text": "a,b\nfrom B,2\n", "notes": None, "rev": saved["rev"]})
        self.assertEqual(code, 200, "after reloading (new rev) the copy can save")
        code, norev = self.call("/api/save", {"c": own, "rel": rel, "text": "x\n", "notes": None})
        self.assertEqual(code, 409, "a save without a rev is refused")

    def test_foreign_md_widths_side_store(self) -> None:
        # fixes dec16: widths of a sheet whose .md is not SHEET's live in store/widths and follow rename, move, delete
        own = S.OWN_CONN_ID
        (S.SHEETS / "Foreign.csv").write_text("a,b\n1,2\n", encoding="utf-8")
        (S.SHEETS / "Foreign.md").write_text("# not ours\n", encoding="utf-8")
        code, o = self.call(f"/api/sheet?c={own}&rel=Foreign.csv")
        self.assertEqual(o["notes_state"], "taken")
        self.assertIsNone(o["widths"])
        self.assertEqual(list(S.WIDTHS.glob("*.yaml")) if S.WIDTHS.exists() else [], [], "opening writes no widths")
        code, sv = self.call("/api/save", {"c": own, "rel": "Foreign.csv", "text": "a,b\n1,2\n", "notes": None,
                                          "rev": o["rev"], "widths": [200, 90]})
        self.assertEqual(code, 200, sv)
        code, o2 = self.call(f"/api/sheet?c={own}&rel=Foreign.csv")
        self.assertEqual(o2["widths"], [200, 90])
        self.assertEqual((S.SHEETS / "Foreign.md").read_text(encoding="utf-8"), "# not ours\n")
        code, stale = self.call("/api/save", {"c": own, "rel": "Foreign.csv", "text": "a,b\n1,2\n", "notes": None,
                                             "rev": o["rev"], "widths": [300, 90]})
        self.assertEqual(code, 409, "a stale widths save is refused too")
        code, rn = self.call("/api/rename", {"c": own, "rel": "Foreign.csv", "name": "Foreign 2"})
        code, o3 = self.call(f"/api/sheet?c={own}&rel={urllib.request.quote(rn['rel'])}")
        self.assertEqual(o3["widths"], [200, 90], "widths follow a rename")
        self.call("/api/folder", {"c": own, "folder": "", "name": "Side"})
        code, mv = self.call("/api/move", {"c": own, "rel": rn["rel"], "folder": "Side"})
        code, o4 = self.call(f"/api/sheet?c={own}&rel={urllib.request.quote(mv['rel'])}")
        self.assertEqual(o4["widths"], [200, 90], "widths follow a move")
        before = len(list(S.WIDTHS.glob("*.yaml")))
        self.call("/api/delete", {"c": own, "rel": mv["rel"]})
        self.assertEqual(len(list(S.WIDTHS.glob("*.yaml"))), before - 1, "widths go when the sheet is deleted")


    def test_widths_side_store_is_yaml(self) -> None:
        # fixes dec16b: the widths side-store is YAML (no JSON sidecars), and rel follows rename and move
        import hashlib

        def side(rel: str, ext: str = "yaml") -> Path:
            key = hashlib.sha256((S.OWN_CONN_ID + "\n" + rel).encode("utf-8")).hexdigest()[:32]
            return S.WIDTHS / (key + "." + ext)

        own = S.OWN_CONN_ID
        (S.SHEETS / "Yaml.csv").write_text("a,b\n1,2\n", encoding="utf-8")
        (S.SHEETS / "Yaml.md").write_text("# someone else's notes\n", encoding="utf-8")
        code, o = self.call(f"/api/sheet?c={own}&rel=Yaml.csv")
        code, sv = self.call("/api/save", {"c": own, "rel": "Yaml.csv", "text": "a,b\n1,2\n", "notes": None,
                                          "rev": o["rev"], "widths": [210, None, 80]})
        self.assertEqual(code, 200, sv)
        y = side("Yaml.csv")
        self.assertTrue(y.is_file(), "widths saved as .yaml")
        self.assertFalse(side("Yaml.csv", "json").exists(), "no .json side file")
        self.assertEqual(list(S.WIDTHS.glob("*.json")), [], "no JSON sidecars in widths")
        text = y.read_text(encoding="utf-8")
        self.assertIn(f'c: "{own}"', text)
        self.assertIn('rel: "Yaml.csv"', text)
        self.assertIn("widths:\n  - 210\n  - null\n  - 80\n", text)
        self.assertFalse(text.lstrip().startswith("{"), "not JSON")
        code, o2 = self.call(f"/api/sheet?c={own}&rel=Yaml.csv")
        self.assertEqual(o2["widths"], [210, None, 80], "YAML widths read back")

        # the stale guard covers the YAML side file
        y.write_text(text.replace("  - 210", "  - 222"), encoding="utf-8")
        code, stale = self.call("/api/save", {"c": own, "rel": "Yaml.csv", "text": "a,b\n1,2\n", "notes": None,
                                             "rev": o2["rev"], "widths": [1]})
        self.assertEqual(code, 409, "a widths change elsewhere makes the save stale")
        code, o3 = self.call(f"/api/sheet?c={own}&rel=Yaml.csv")
        self.assertEqual(o3["widths"], [222, None, 80])

        code, rn = self.call("/api/rename", {"c": own, "rel": "Yaml.csv", "name": "Yaml 2"})
        self.assertFalse(y.exists(), "old side file moved away")
        y2 = side(rn["rel"])
        self.assertTrue(y2.is_file())
        self.assertIn(f'rel: "{rn["rel"]}"', y2.read_text(encoding="utf-8"), "rel inside updated on rename")
        code, o4 = self.call(f"/api/sheet?c={own}&rel={urllib.request.quote(rn['rel'])}")
        self.assertEqual(o4["widths"], [222, None, 80])
        self.call("/api/folder", {"c": own, "folder": "", "name": "YamlSide"})
        code, mv = self.call("/api/move", {"c": own, "rel": rn["rel"], "folder": "YamlSide"})
        y3 = side(mv["rel"])
        self.assertFalse(y2.exists())
        self.assertIn(f'rel: "{mv["rel"]}"', y3.read_text(encoding="utf-8"), "rel inside updated on move")
        code, o5 = self.call(f"/api/sheet?c={own}&rel={urllib.request.quote(mv['rel'])}")
        self.assertEqual(o5["widths"], [222, None, 80], "widths follow the move")

        # a JSON side file from b572f96 is still read, and becomes YAML on the next widths save
        (S.SHEETS / "OldJson.csv").write_text("a,b\n1,2\n", encoding="utf-8")
        (S.SHEETS / "OldJson.md").write_text("# not ours\n", encoding="utf-8")
        S.WIDTHS.mkdir(parents=True, exist_ok=True)
        side("OldJson.csv", "json").write_text(json.dumps({"c": own, "rel": "OldJson.csv", "widths": [150, 60]}) + "\n", encoding="utf-8")
        code, oj = self.call(f"/api/sheet?c={own}&rel=OldJson.csv")
        self.assertEqual(oj["widths"], [150, 60], "old JSON widths still read")
        code, sv = self.call("/api/save", {"c": own, "rel": "OldJson.csv", "text": "a,b\n1,2\n", "notes": None,
                                          "rev": oj["rev"], "widths": [151, 60]})
        self.assertEqual(code, 200, sv)
        self.assertTrue(side("OldJson.csv").is_file())
        self.assertFalse(side("OldJson.csv", "json").exists(), "old JSON side file replaced by YAML")
        code, oj2 = self.call(f"/api/sheet?c={own}&rel=OldJson.csv")
        self.assertEqual(oj2["widths"], [151, 60])
        self.assertEqual((S.SHEETS / "OldJson.md").read_text(encoding="utf-8"), "# not ours\n")


if __name__ == "__main__":
    unittest.main()
