#!/usr/bin/env python3
"""SHEET (working name) · cc.sht: a small rose-native spreadsheet. Slice 0.

A sheet is a plain CSV (or TSV) file in a File Cabinet connection, with its notes
(and column types, widths and column notes as YAML front matter) in a same-name
.md beside it. Every path rule for that pair lives in SheetSource below, so a
later .rosesheet folder can be one more source without touching the grid.

New sheets go in store/sheets (this rom's own connection) or the folder open in
the shelf. Loopback only: there is no LAN lock in slice 0, so any other bind is refused.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent  # sht_sys
ROM = ROOT.parent.parent  # SHEET
STORE = Path(os.environ.get("SHT_STORE") or (ROM / "store"))
SHEETS = STORE / "sheets"
WIDTHS = STORE / "widths"  # fixes dec16: column widths of sheets whose .md is not SHEET's (never written into that .md)
PLACE = STORE / "place.cfg"  # where the shelf was (connection, folder, last sheet). key=value lines.
HOST = os.environ.get("SHT_HOST", "127.0.0.1")
PORT = int(os.environ.get("SHT_PORT", "43197"))
SKU = "cc.sht"
LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "::1")
MAX_TEXT = 5_000_000
LOCK = threading.Lock()
OWN_CONN_ID = "sht-sheets"
NAME_OK = re.compile(r"^[^<>:\"/\\|?*\x00-\x1f]{1,80}$")


def _mypi_yaml_root(cfg: Path) -> Path | None:
    raw = ""
    for line in cfg.read_text(encoding="utf-8").splitlines():
        t = line.split("#", 1)[0].strip()
        if t.startswith("root:"):
            raw = t.split(":", 1)[1].strip().strip("'").strip('"')
            break
    if not raw:
        return None
    root = Path(os.path.expandvars(os.path.expanduser(raw)))
    if not root.is_absolute():
        root = (cfg.parent / root).resolve()
    return root


def _shared_cabs() -> Path | None:
    """The shared cabinet library (connections list), in order: MYPI_ROOT, the root
    named by a parent mypi.yaml, then a parent .mypi/ folder (inside a Surface).
    None when no shared library is found (a standalone checkout)."""
    env = os.environ.get("MYPI_ROOT", "").strip()
    if env:
        lib = Path(os.path.expandvars(os.path.expanduser(env))).resolve() / "libs" / "cabs"
        return lib if (lib / "connections.py").is_file() else None
    here = Path(__file__).resolve().parent
    for p in (here, *here.parents):
        cfg = p / "mypi.yaml"
        if cfg.is_file():
            try:
                root = _mypi_yaml_root(cfg)
            except OSError:
                root = None
            if root is not None:
                lib = root / "libs" / "cabs"
                if (lib / "connections.py").is_file():
                    return lib
            break
        lib = p / ".mypi" / "libs" / "cabs"
        if (lib / "connections.py").is_file():
            return lib
    return None


# Standalone checkout: the cabinet library bundled beside this file
# (prod/sht_sys/vendor/cabs) is used when no shared library is found. A shared
# library found above still wins.
_BUNDLED_CABS = ROOT / "vendor" / "cabs"
_CABS = _shared_cabs()
for _p in ([_CABS] if _CABS is not None else []) + [_BUNDLED_CABS]:
    for _q in (_p, _p / "vendor"):
        if _q.is_dir() and str(_q) not in sys.path:
            sys.path.append(str(_q))

try:
    import connections as conn_lib  # noqa: E402  the shared connections list (read-only here)
except Exception:  # the cabinet list is optional: the rom's own folder always works
    conn_lib = None


def connectors_path() -> Path | None:
    env = os.environ.get("SHT_CONNECTORS", "").strip()
    if env:
        return Path(env)
    if conn_lib is None:
        return None
    try:
        return conn_lib.path()
    except Exception:
        return None


# ---------- paths ----------
def _clean_rel(rel: str) -> str | None:
    rel = (rel or "").replace("\\", "/").strip()
    while rel.startswith("/"):
        rel = rel[1:]
    parts: list[str] = []
    for part in rel.split("/"):
        if part in ("", "."):
            continue
        if part == ".." or ":" in part:
            return None
        parts.append(part)
    return "/".join(parts)


def _under(root: Path, rel: str) -> Path | None:
    cleaned = _clean_rel(rel)
    if cleaned is None:
        return None
    try:
        root = root.resolve()
        target = (root / cleaned).resolve() if cleaned else root
    except OSError:
        return None
    if target != root and root not in target.parents:
        return None
    return target


def own_connection() -> dict[str, str]:
    SHEETS.mkdir(parents=True, exist_ok=True)
    return {"id": OWN_CONN_ID, "name": "SHEET", "path": str(SHEETS.resolve()), "color": "", "starred": True}


def connections() -> list[dict[str, Any]]:
    """This rom's own folder first, then the File Cabinet's connections. Read-only: never writes the list."""
    out: list[dict[str, Any]] = [own_connection()]
    p = connectors_path()
    rows: list[Any] = []
    if p is not None and conn_lib is not None:
        try:
            rows = conn_lib.rows(p)
        except Exception:
            rows = []
    seen = {out[0]["path"]}
    for row in rows:
        if not isinstance(row, dict) or not row.get("id") or not row.get("path"):
            continue
        try:
            root = Path(str(row["path"])).expanduser().resolve()
        except OSError:
            continue
        if not root.is_dir() or str(root) in seen:
            continue
        seen.add(str(root))
        color = str(row.get("color") or "")
        out.append({
            "id": str(row["id"]),
            "name": str(row.get("name") or row["id"]),
            "path": str(root),
            "color": color if re.fullmatch(r"#[0-9a-fA-F]{6}", color) else "",
            "starred": bool(row.get("starred")),
        })
    return out[:1] + sorted(out[1:], key=lambda r: 0 if r["starred"] else 1)


def connection(cid: str) -> dict[str, Any] | None:
    return next((r for r in connections() if r["id"] == cid), None)


# ---------- the sheet source: every path rule for a sheet lives here ----------
class SheetSource:
    """A CSV or TSV file plus a same-name .md beside it for notes and column front matter.

    A .rosesheet folder (a later slice) is meant to be another class with these same
    methods: kind, data_path, notes_path, read, write, export_path, is_sheet, new_in.
    """

    KINDS = {".csv": "csv", ".tsv": "tsv"}
    NOTES_EXT = ".md"
    EXPORT_TAIL = ".values.csv"  # Export CSV writes <name>.values.csv; it is a copy of the values, never a sheet
    MARK = "sheet: cc.sht"  # a notes file is ours when its front matter carries this

    def __init__(self, data_path: Path) -> None:
        self.data_path = data_path
        self.kind = self.KINDS[data_path.suffix.lower()]
        self.notes_path = data_path.with_suffix(self.NOTES_EXT)

    @classmethod
    def is_export(cls, p: Path) -> bool:
        return p.name.lower().endswith(cls.EXPORT_TAIL)

    @classmethod
    def is_sheet(cls, p: Path) -> bool:
        return p.is_file() and p.suffix.lower() in cls.KINDS and not cls.is_export(p)

    @classmethod
    def of(cls, p: Path) -> "SheetSource | None":
        return cls(p) if cls.is_sheet(p) else None

    @classmethod
    def new_in(cls, folder: Path, name: str) -> "SheetSource":
        base = name.strip() or "Untitled sheet"
        stem, n = base, 2
        return cls(folder / (free_stem(folder, base) + ".csv"))

    def title(self) -> str:
        return self.data_path.stem

    def notes_state(self) -> str:
        """none (no notes file), ours, or taken (a .md by that name that this rom did not write)."""
        if not self.notes_path.exists():
            return "none"
        try:
            head = self.notes_path.read_text(encoding="utf-8-sig")[:4000].replace("\r\n", "\n")
        except (OSError, UnicodeDecodeError):
            return "taken"
        if head.startswith("---\n"):
            end = head.find("\n---", 3)
            front = head[4:end] if end > 0 else ""
            if any(line.strip() == self.MARK for line in front.split("\n")):
                return "ours"
        return "taken"

    def read(self) -> dict[str, Any]:
        text = self.data_path.read_text(encoding="utf-8-sig")
        state = self.notes_state()
        notes = self.notes_path.read_text(encoding="utf-8-sig") if state == "ours" else None
        return {"kind": self.kind, "text": text, "notes": notes, "notes_state": state,
                "mtime": int(self.data_path.stat().st_mtime * 1000)}

    def write(self, text: str, notes: str | None) -> str:
        """Write the data file, and the notes file when there is one to write. Returns the notes state."""
        _atomic_write(self.data_path, text)
        state = self.notes_state()
        if notes is not None and state != "taken":
            _atomic_write(self.notes_path, notes)
            state = "ours"
        return state

    def export_path(self) -> Path:
        return self.data_path.with_name(self.data_path.stem + self.EXPORT_TAIL)


def stem_taken(folder: Path, stem: str) -> bool:
    """A stem is taken when a sheet, its notes or its export by that name is already in the folder."""
    return any((folder / (stem + ext)).exists() for ext in (".csv", ".tsv", SheetSource.NOTES_EXT, SheetSource.EXPORT_TAIL))


def free_stem(folder: Path, base: str) -> str:
    """base, else "base 2", "base 3"... (the same rule New sheet always had)."""
    stem, n = base, 2
    while stem_taken(folder, stem):
        stem = f"{base} {n}"
        n += 1
    return stem


def free_dir(folder: Path, base: str) -> Path:
    target, n = folder / base, 2
    while target.exists():
        target = folder / f"{base} {n}"
        n += 1
    return target


def _lf(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _atomic_write(path: Path, text: str) -> None:
    tmp = path.with_name("." + path.name + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(_lf(text))
    os.replace(tmp, path)


# ---------- place memory (key=value, not json) ----------

# ---------- fixes dec16: stale-save guard and the widths side-store ----------
def _widths_path(cid: str, rel: str) -> Path:
    key = hashlib.sha256((cid + "\n" + (_clean_rel(rel) or "")).encode("utf-8")).hexdigest()[:32]
    return WIDTHS / (key + ".yaml")


def _widths_json_path(cid: str, rel: str) -> Path:
    """The first side-store format (b572f96, JSON). Still read, and replaced by YAML on the next widths save."""
    return _widths_path(cid, rel).with_suffix(".json")


def _yaml_scalar(v: str) -> str:
    bs = chr(92)
    return '"' + v.replace(bs, bs + bs).replace('"', bs + '"') + '"'


def _yaml_unquote(v: str) -> str:
    v = v.strip()
    bs = chr(92)
    if len(v) >= 2 and v[0] == v[-1] == '"':
        out, i = [], 1
        while i < len(v) - 1:
            if v[i] == bs and i + 1 < len(v) - 1:
                out.append(v[i + 1]); i += 2
            else:
                out.append(v[i]); i += 1
        return "".join(out)
    if len(v) >= 2 and v[0] == v[-1] == "'":
        return v[1:-1].replace("''", "'")
    return v


def _widths_yaml(cid: str, rel: str, widths: list[Any]) -> str:
    lines = ["# SHEET (cc.sht): column widths for a sheet whose .md is not SHEET's.",
             f"c: {_yaml_scalar(cid)}", f"rel: {_yaml_scalar(rel)}", "widths:"]
    lines += ["  - " + ("null" if w is None else str(int(w))) for w in widths]
    return "\n".join(lines) + "\n"


def _parse_widths_yaml(text: str) -> list[Any] | None:
    out: list[Any] = []
    in_list = False
    for raw in text.replace("\r\n", "\n").split("\n"):
        line = raw.rstrip()
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not line.startswith(" "):
            in_list = line.strip() == "widths:"
            if line.strip().startswith("widths:") and line.strip() != "widths:":
                inner = line.strip()[7:].strip()
                if inner.startswith("[") and inner.endswith("]"):
                    for part in inner[1:-1].split(","):
                        part = part.strip()
                        out.append(int(part) if part.lstrip("-").isdigit() else None)
                    return out
            continue
        if in_list and line.strip().startswith("- "):
            part = line.strip()[2:].strip()
            out.append(int(part) if part.lstrip("-").isdigit() else None)
    return out if out else None


def _read_widths(cid: str, rel: str) -> list[Any] | None:
    p = _widths_path(cid, rel)
    try:
        return _parse_widths_yaml(p.read_text(encoding="utf-8"))
    except OSError:
        pass
    try:
        data = json.loads(_widths_json_path(cid, rel).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    w = data.get("widths") if isinstance(data, dict) else None
    return w if isinstance(w, list) else None


def sheet_rev(src: "SheetSource", cid: str, rel: str) -> str:
    """A token for what is on disk now: the data file, its .md (whoever wrote it) and its widths side file."""
    h = hashlib.sha256()
    for p in (src.data_path, src.notes_path, _widths_path(cid, rel), _widths_json_path(cid, rel)):
        try:
            h.update(p.read_bytes())
        except OSError:
            h.update(b"\x00missing")
        h.update(b"\x00")
    return h.hexdigest()[:24]


def _move_widths(cid: str, old_rel: str, new_rel: str | None) -> None:
    """The widths side file follows a renamed or moved sheet; on delete (new_rel None) it goes too."""
    old, old_json = _widths_path(cid, old_rel), _widths_json_path(cid, old_rel)
    try:
        if new_rel is None:
            for p in (old, old_json):
                if p.is_file():
                    p.unlink()
            return
        widths = _read_widths(cid, old_rel)
        if widths is None:
            return
        WIDTHS.mkdir(parents=True, exist_ok=True)
        # rewritten, so the rel inside names the sheet's new place
        _atomic_write(_widths_path(cid, new_rel), _widths_yaml(cid, _clean_rel(new_rel) or "", widths))
        for p in (old, old_json):
            if p.is_file():
                p.unlink()
    except OSError:
        pass


def load_place() -> dict[str, str]:
    out: dict[str, str] = {}
    try:
        for line in PLACE.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip()
    except OSError:
        pass
    return out


def save_place(place: dict[str, str]) -> None:
    STORE.mkdir(parents=True, exist_ok=True)
    lines = ["# SHEET (cc.sht) shelf place. Written by the rom."]
    for k in ("connection", "folder", "open"):
        v = str(place.get(k) or "").replace("\n", " ")
        lines.append(f"{k}={v}")
    _atomic_write(PLACE, "\n".join(lines) + "\n")


# ---------- shelf ----------
def browse(cid: str | None, rel: str | None) -> dict[str, Any]:
    place = load_place()
    rows = connections()
    if cid is None:
        cid, rel = place.get("connection") or OWN_CONN_ID, place.get("folder") or ""
    row = next((r for r in rows if r["id"] == cid), None) or rows[0]
    folder = _under(Path(row["path"]), rel or "")
    if folder is None or not folder.is_dir():
        folder, rel = Path(row["path"]), ""
    rel = _clean_rel(rel or "") or ""
    entries: list[dict[str, str]] = []
    try:
        children = sorted(folder.iterdir(), key=lambda p: p.name.lower())
    except OSError:
        children = []
    for child in children:
        if child.name.startswith(".") or child.name.lower() == "desktop.ini":
            continue
        child_rel = f"{rel}/{child.name}" if rel else child.name
        try:
            if child.is_dir():
                entries.append({"kind": "dir", "name": child.name, "rel": child_rel})
            elif SheetSource.is_sheet(child):
                entries.append({"kind": "sheet", "name": SheetSource(child).title(), "rel": child_rel,
                                "file": child.name})
        except OSError:
            continue
    entries.sort(key=lambda e: (0 if e["kind"] == "dir" else 1, e["name"].lower()))
    place.update({"connection": row["id"], "folder": rel})
    save_place(place)
    return {
        "ok": True,
        "connections": [{k: r[k] for k in ("id", "name", "color", "starred")} for r in rows],
        "connection": {"id": row["id"], "name": row["name"], "rel": rel},
        "entries": entries,
        "open": place.get("open") or "",
    }


def resolve(cid: str, rel: str) -> tuple[SheetSource | None, str]:
    row = connection(cid)
    if row is None:
        return None, "no such connection"
    target = _under(Path(row["path"]), rel)
    if target is None:
        return None, "that file is not in this connection"
    src = SheetSource.of(target)
    if src is None:
        return None, "choose a sheet"
    return src, ""


def open_sheet(cid: str, rel: str) -> dict[str, Any]:
    src, why = resolve(cid, rel)
    if src is None:
        return {"ok": False, "error": why}
    try:
        data = src.read()
    except (OSError, UnicodeDecodeError):
        return {"ok": False, "error": "could not read that sheet"}
    place = load_place()
    parent = (_clean_rel(rel) or "").rsplit("/", 1)[0] if "/" in (_clean_rel(rel) or "") else ""
    place.update({"connection": cid, "folder": parent, "open": f"{cid}|{_clean_rel(rel)}"})
    save_place(place)
    clean = _clean_rel(rel) or ""
    extra: dict[str, Any] = {"rev": sheet_rev(src, cid, clean)}
    if data.get("notes_state") != "ours":  # a foreign .md stays behind on rename, so "none" can still have side widths
        extra["widths"] = _read_widths(cid, clean)
    return {"ok": True, "c": cid, "rel": clean, "title": src.title(), **data, **extra}


def save_sheet(cid: str, rel: str, text: Any, notes: Any, rev: Any = None, widths: Any = None) -> dict[str, Any]:
    if not isinstance(text, str) or len(text) > MAX_TEXT:
        return {"ok": False, "error": "nothing to save"}
    if notes is not None and (not isinstance(notes, str) or len(notes) > MAX_TEXT):
        return {"ok": False, "error": "notes too long"}
    src, why = resolve(cid, rel)
    if src is None:
        return {"ok": False, "error": why}
    clean = _clean_rel(rel) or ""
    # fixes dec16: a copy that is out of date (the sheet changed in another tab or window) never overwrites
    if not isinstance(rev, str) or rev != sheet_rev(src, cid, clean):
        return {"ok": False, "stale": True, "_code": 409,
                "error": "This sheet changed elsewhere. Your changes here are not saved. Reload to see the saved sheet."}
    try:
        state = src.write(text, notes)
        if state != "ours" and isinstance(widths, list) and widths:
            WIDTHS.mkdir(parents=True, exist_ok=True)
            clean_w = [int(w) if isinstance(w, (int, float)) and not isinstance(w, bool) else None for w in widths[:512]]
            _atomic_write(_widths_path(cid, clean), _widths_yaml(cid, clean, clean_w))
            old_json = _widths_json_path(cid, clean)
            if old_json.is_file():
                old_json.unlink()
    except (OSError, ValueError, OverflowError):
        return {"ok": False, "error": "could not save"}
    return {"ok": True, "notes_state": state, "mtime": int(src.data_path.stat().st_mtime * 1000),
            "rev": sheet_rev(src, cid, clean)}


def new_sheet(cid: str, folder_rel: str, name: str, text: str) -> dict[str, Any]:
    row = connection(cid)
    if row is None:
        return {"ok": False, "error": "no such connection"}
    folder = _under(Path(row["path"]), folder_rel)
    if folder is None or not folder.is_dir():
        return {"ok": False, "error": "that folder is not in this connection"}
    name = (name or "").strip()
    if name and not NAME_OK.match(name):
        return {"ok": False, "error": "that name has characters a file cannot use"}
    if name.lower().endswith(".values"):
        return {"ok": False, "error": "a name ending in .values is kept for Export CSV files"}
    src = SheetSource.new_in(folder, name)
    try:
        _atomic_write(src.data_path, text if isinstance(text, str) and len(text) < MAX_TEXT else "\n")
    except OSError:
        return {"ok": False, "error": "could not make that sheet"}
    rel = src.data_path.relative_to(Path(row["path"]).resolve()).as_posix()
    return open_sheet(cid, rel)


def export_values(cid: str, rel: str, text: Any) -> dict[str, Any]:
    if not isinstance(text, str) or len(text) > MAX_TEXT:
        return {"ok": False, "error": "nothing to export"}
    src, why = resolve(cid, rel)
    if src is None:
        return {"ok": False, "error": why}
    dest = src.export_path()
    try:
        _atomic_write(dest, text)
    except OSError:
        return {"ok": False, "error": "could not export"}
    return {"ok": True, "file": dest.name}


# ---------- rename / move / delete a sheet, new folder (batch dec16) ----------
# A sheet travels with its own .md (only when SHEET wrote it) and its Export CSV copy.
# Delete never erases: it moves the files into .sht-trash at the top of the connection (like MED's .med-trash).
TRASH_NAME = ".sht-trash"


def _clean_name(name: str) -> tuple[str, str]:
    name = (name or "").strip()
    if name and not NAME_OK.match(name):
        return "", "that name has characters a file cannot use"
    if name.lower().endswith(".values"):
        return "", "a name ending in .values is kept for Export CSV files"
    return name, ""


def _companions(src: SheetSource) -> list[Path]:
    """The files that travel with a sheet: the data file, its notes when ours, its export when there."""
    out = [src.data_path]
    if src.notes_state() == "ours":
        out.append(src.notes_path)
    if src.export_path().is_file():
        out.append(src.export_path())
    return out


def _relocate(src: SheetSource, folder: Path, stem: str) -> SheetSource:
    """Move the sheet and its companions to folder/stem.*; if one move fails, the ones already done are put back."""
    moves: list[tuple[Path, Path]] = []
    for p in _companions(src):
        if p == src.data_path:
            dest = folder / (stem + src.data_path.suffix)
        elif p == src.notes_path:
            dest = folder / (stem + SheetSource.NOTES_EXT)
        else:
            dest = folder / (stem + SheetSource.EXPORT_TAIL)
        moves.append((p, dest))
    done: list[tuple[Path, Path]] = []
    try:
        for a, b in moves:
            os.replace(a, b)
            done.append((a, b))
    except OSError:
        for a, b in reversed(done):  # put back what already moved
            try:
                os.replace(b, a)
            except OSError:
                pass
        raise
    return SheetSource(folder / (stem + src.data_path.suffix))


def _rel_of(row: dict[str, Any], p: Path) -> str:
    return p.relative_to(Path(row["path"]).resolve()).as_posix()


def _fix_place(cid: str, old_rel: str, new_rel: str | None) -> None:
    place = load_place()
    if place.get("open") == f"{cid}|{old_rel}":
        place["open"] = f"{cid}|{new_rel}" if new_rel else ""
        save_place(place)


def rename_sheet(cid: str, rel: str, name: str) -> dict[str, Any]:
    src, why = resolve(cid, rel)
    if src is None:
        return {"ok": False, "error": why}
    name, why = _clean_name(name)
    if why:
        return {"ok": False, "error": why}
    if not name or name == src.title():
        return {"ok": True, "rel": _clean_rel(rel), "title": src.title(), "same": True}
    folder = src.data_path.parent
    if name.lower() == src.title().lower():
        stem = name  # only the case changes: the same file on Windows, so no "Name 2"
    else:
        stem = free_stem(folder, name)
    try:
        moved = _relocate(src, folder, stem)
    except OSError:
        return {"ok": False, "error": "could not rename that sheet"}
    row = connection(cid)
    new_rel = _rel_of(row, moved.data_path)
    _fix_place(cid, _clean_rel(rel) or "", new_rel)
    _move_widths(cid, _clean_rel(rel) or "", new_rel)
    return {"ok": True, "rel": new_rel, "title": moved.title()}


def move_sheet(cid: str, rel: str, folder_rel: str) -> dict[str, Any]:
    src, why = resolve(cid, rel)
    if src is None:
        return {"ok": False, "error": why}
    row = connection(cid)
    folder = _under(Path(row["path"]), folder_rel)
    if folder is None or not folder.is_dir() or TRASH_NAME in folder.relative_to(Path(row["path"]).resolve()).parts:
        return {"ok": False, "error": "that folder is not in this connection"}
    if folder.resolve() == src.data_path.parent.resolve():
        return {"ok": True, "rel": _clean_rel(rel), "title": src.title(), "same": True}
    try:
        moved = _relocate(src, folder, free_stem(folder, src.title()))
    except OSError:
        return {"ok": False, "error": "could not move that sheet"}
    new_rel = _rel_of(row, moved.data_path)
    _fix_place(cid, _clean_rel(rel) or "", new_rel)
    _move_widths(cid, _clean_rel(rel) or "", new_rel)
    return {"ok": True, "rel": new_rel, "title": moved.title()}


def delete_sheet(cid: str, rel: str) -> dict[str, Any]:
    src, why = resolve(cid, rel)
    if src is None:
        return {"ok": False, "error": why}
    row = connection(cid)
    trash = Path(row["path"]).resolve() / TRASH_NAME
    try:
        trash.mkdir(exist_ok=True)
        stem = free_stem(trash, f"{src.title()}--{time.strftime('%Y%m%d-%H%M%S')}")
        _relocate(src, trash, stem)
    except OSError:
        return {"ok": False, "error": "could not delete that sheet"}
    _fix_place(cid, _clean_rel(rel) or "", None)
    _move_widths(cid, _clean_rel(rel) or "", None)
    return {"ok": True, "trash": f"{TRASH_NAME}/{stem}{src.data_path.suffix}"}


def new_folder(cid: str, folder_rel: str, name: str) -> dict[str, Any]:
    if cid != OWN_CONN_ID:
        return {"ok": False, "error": "new folders go in SHEET's own folder"}
    row = connection(cid)
    folder = _under(Path(row["path"]), folder_rel)
    if folder is None or not folder.is_dir():
        return {"ok": False, "error": "that folder is not in this connection"}
    name, why = _clean_name(name)
    if why:
        return {"ok": False, "error": why}
    if name.startswith("."):
        return {"ok": False, "error": "a folder name cannot start with a dot"}
    target = free_dir(folder, name or "Untitled folder")
    try:
        target.mkdir()
    except OSError:
        return {"ok": False, "error": "could not make that folder"}
    return {"ok": True, "rel": _rel_of(row, target), "name": target.name}


def all_folders(cid: str) -> dict[str, Any]:
    """Every folder in a connection (for Move to), top first. Skips dot folders (trash) and stops at 500."""
    row = connection(cid)
    if row is None:
        return {"ok": False, "error": "no such connection"}
    root = Path(row["path"]).resolve()
    out = [""]
    for dirpath, dirnames, _files in os.walk(root):
        dirnames[:] = sorted((d for d in dirnames if not d.startswith(".")), key=str.lower)
        for d in dirnames:
            out.append((Path(dirpath) / d).relative_to(root).as_posix())
            if len(out) >= 500:
                return {"ok": True, "folders": out}
    return {"ok": True, "folders": out}




# ---------- Voss Pocket Ledger: folder tree, folder rename/delete/meta, duplicate, restore ----------
TAB_COLORS = ("marigold", "sage", "periwinkle")


def _folder_meta_path() -> Path:
    return STORE / "voss_folders.json"


def _load_folder_meta() -> dict[str, Any]:
    path = _folder_meta_path()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _save_folder_meta(data: dict[str, Any]) -> None:
    path = _folder_meta_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    _atomic_write(path, json.dumps(data, indent=2, ensure_ascii=False) + chr(10))


def _conn_meta(meta: dict[str, Any], cid: str) -> dict[str, Any]:
    cm = meta.setdefault(cid, {})
    if not isinstance(cm.get("tabs"), dict):
        cm["tabs"] = {}
    if not isinstance(cm.get("collapsed"), dict):
        cm["collapsed"] = {}
    if not isinstance(cm.get("order"), list):
        cm["order"] = []
    return cm


def tree_view(cid: str | None) -> dict[str, Any]:
    """One-level folder tree + unfiled sheets for the Voss Pocket Ledger sidebar."""
    rows = connections()
    place = load_place()
    want = cid or place.get("connection") or OWN_CONN_ID
    row = next((r for r in rows if r["id"] == want), None) or rows[0]
    cid_eff = row["id"]
    root = Path(row["path"]).resolve()
    if not root.is_dir():
        return {"ok": False, "error": "connection folder not found"}
    meta = _load_folder_meta()
    cm = _conn_meta(meta, cid_eff)
    dirty = False

    folder_map: dict[str, dict[str, Any]] = {}
    unfiled: list[dict[str, Any]] = []
    try:
        children = sorted(root.iterdir(), key=lambda p: p.name.lower())
    except OSError:
        children = []

    for child in children:
        if child.name.startswith("."):
            continue
        try:
            if child.is_dir():
                frel = child.name
                sheets_in: list[dict[str, Any]] = []
                try:
                    for sub in sorted(child.iterdir(), key=lambda p: p.name.lower()):
                        if sub.name.startswith("."):
                            continue
                        if SheetSource.is_sheet(sub):
                            sheets_in.append({
                                "rel": f"{frel}/{sub.name}",
                                "name": SheetSource(sub).title(),
                                "file": sub.name,
                            })
                except OSError:
                    pass
                if frel not in cm["tabs"]:
                    used = len(cm["tabs"])
                    cm["tabs"][frel] = TAB_COLORS[used % len(TAB_COLORS)]
                    dirty = True
                folder_map[frel] = {
                    "rel": frel,
                    "name": child.name,
                    "tab": cm["tabs"][frel],
                    "collapsed": bool(cm["collapsed"].get(frel, False)),
                    "sheets": sheets_in,
                }
            elif SheetSource.is_sheet(child):
                unfiled.append({
                    "rel": child.name,
                    "name": SheetSource(child).title(),
                    "file": child.name,
                })
        except OSError:
            continue

    ordered_rels = [r for r in cm["order"] if r in folder_map]
    for r in sorted(folder_map.keys(), key=str.lower):
        if r not in ordered_rels:
            ordered_rels.append(r)
    if ordered_rels != cm["order"]:
        cm["order"] = ordered_rels
        dirty = True
    if dirty:
        _save_folder_meta(meta)

    folders = [folder_map[r] for r in ordered_rels]
    total = len(unfiled) + sum(len(f["sheets"]) for f in folders)
    place["connection"] = cid_eff
    save_place(place)
    return {
        "ok": True,
        "connections": [{k: r[k] for k in ("id", "name", "color", "starred")} for r in rows],
        "connection": {"id": cid_eff, "name": row["name"]},
        "folders": folders,
        "unfiled": unfiled,
        "totalSheets": total,
        "open": place.get("open") or "",
    }


def rename_folder(cid: str, rel: str, name: str) -> dict[str, Any]:
    row = connection(cid)
    if row is None:
        return {"ok": False, "error": "no such connection"}
    clean = _clean_rel(rel)
    if not clean:
        return {"ok": False, "error": "cannot rename the root folder"}
    root = Path(row["path"]).resolve()
    target = _under(root, clean)
    if target is None or not target.is_dir() or target == root or TRASH_NAME in target.relative_to(root).parts:
        return {"ok": False, "error": "that folder is not in this connection"}
    name, why = _clean_name(name)
    if why:
        return {"ok": False, "error": why}
    if not name or name.startswith("."):
        return {"ok": False, "error": "choose a valid folder name"}
    if name == target.name:
        return {"ok": True, "rel": clean, "name": target.name, "same": True}
    parent = target.parent
    if name.lower() == target.name.lower():
        dest = parent / name
    else:
        dest = free_dir(parent, name)
    try:
        os.replace(target, dest)
    except OSError:
        return {"ok": False, "error": "could not rename that folder"}
    new_rel = _rel_of(row, dest)
    place = load_place()
    op = place.get("open") or ""
    prefix = f"{cid}|{clean}/"
    if op.startswith(prefix):
        place["open"] = f"{cid}|{new_rel}/{op[len(prefix):]}"
    if place.get("folder") == clean:
        place["folder"] = new_rel
    save_place(place)
    meta = _load_folder_meta()
    cm = _conn_meta(meta, cid)
    if clean in cm["tabs"]:
        cm["tabs"][new_rel] = cm["tabs"].pop(clean)
    if clean in cm["collapsed"]:
        cm["collapsed"][new_rel] = cm["collapsed"].pop(clean)
    cm["order"] = [new_rel if x == clean else x for x in cm["order"]]
    _save_folder_meta(meta)
    return {"ok": True, "rel": new_rel, "name": dest.name}


def delete_folder(cid: str, rel: str, mode: str = "unfile") -> dict[str, Any]:
    row = connection(cid)
    if row is None:
        return {"ok": False, "error": "no such connection"}
    clean = _clean_rel(rel)
    if not clean:
        return {"ok": False, "error": "cannot delete the root folder"}
    root = Path(row["path"]).resolve()
    target = _under(root, clean)
    if target is None or not target.is_dir() or target == root or TRASH_NAME in target.relative_to(root).parts:
        return {"ok": False, "error": "that folder is not in this connection"}

    sheets_in: list[SheetSource] = []
    try:
        for child in sorted(target.iterdir(), key=lambda p: p.name.lower()):
            if SheetSource.is_sheet(child):
                sheets_in.append(SheetSource(child))
    except OSError:
        return {"ok": False, "error": "could not inspect that folder"}

    meta = _load_folder_meta()
    cm = _conn_meta(meta, cid)
    old_tab = cm["tabs"].get(clean, TAB_COLORS[0])

    trash_dir = root / TRASH_NAME
    trash_dir.mkdir(exist_ok=True)
    moved_map: list[dict[str, str]] = []

    if mode == "unfile" or not sheets_in:
        for src in sheets_in:
            old_rel = _rel_of(row, src.data_path)
            try:
                moved = _relocate(src, root, free_stem(root, src.title()))
            except OSError:
                return {"ok": False, "error": "could not move sheets out of that folder"}
            new_rel = _rel_of(row, moved.data_path)
            _fix_place(cid, old_rel, new_rel)
            _move_widths(cid, old_rel, new_rel)
            moved_map.append({"old_rel": old_rel, "new_rel": new_rel})
        dest = free_dir(trash_dir, f"{target.name}--{time.strftime('%Y%m%d-%H%M%S')}")
        try:
            os.replace(target, dest)
        except OSError:
            return {"ok": False, "error": "could not remove that folder"}
        trash_rel = _rel_of(row, dest)
    else:
        dest = free_dir(trash_dir, f"{target.name}--{time.strftime('%Y%m%d-%H%M%S')}")
        try:
            os.replace(target, dest)
        except OSError:
            return {"ok": False, "error": "could not delete that folder"}
        trash_rel = _rel_of(row, dest)
        place = load_place()
        op = place.get("open") or ""
        if op.startswith(f"{cid}|{clean}/"):
            place["open"] = ""
            save_place(place)

    cm["tabs"].pop(clean, None)
    cm["collapsed"].pop(clean, None)
    cm["order"] = [x for x in cm["order"] if x != clean]
    _save_folder_meta(meta)
    return {
        "ok": True,
        "rel": clean,
        "mode": mode,
        "moved": moved_map,
        "trash": trash_rel,
        "tab": old_tab,
    }


def set_folder_meta(cid: str, rel: str | None, tab: str | None, collapsed: Any, order: Any) -> dict[str, Any]:
    row = connection(cid)
    if row is None:
        return {"ok": False, "error": "no such connection"}
    meta = _load_folder_meta()
    cm = _conn_meta(meta, cid)
    clean = _clean_rel(rel) if rel else ""
    if clean and tab in TAB_COLORS:
        cm["tabs"][clean] = tab
    if clean and isinstance(collapsed, bool):
        cm["collapsed"][clean] = collapsed
    if isinstance(order, list):
        cm["order"] = [str(x) for x in order if isinstance(x, str)]
    _save_folder_meta(meta)
    return {"ok": True}


def duplicate_sheet(cid: str, rel: str) -> dict[str, Any]:
    src, why = resolve(cid, rel)
    if src is None:
        return {"ok": False, "error": why}
    row = connection(cid)
    folder = src.data_path.parent
    stem = free_stem(folder, f"{src.title()} copy")
    dest_data = folder / (stem + src.data_path.suffix)
    try:
        shutil.copy2(src.data_path, dest_data)
        if src.notes_state() == "ours":
            shutil.copy2(src.notes_path, folder / (stem + SheetSource.NOTES_EXT))
    except OSError:
        return {"ok": False, "error": "could not duplicate that sheet"}
    return {"ok": True, "rel": _rel_of(row, dest_data), "title": stem}


def restore_item(cid: str, trash_rel: str, target_folder: str = "", name: str = "", tab: str = "") -> dict[str, Any]:
    row = connection(cid)
    if row is None:
        return {"ok": False, "error": "no such connection"}
    root = Path(row["path"]).resolve()
    tpath = _under(root, trash_rel)
    if tpath is None or not tpath.exists():
        return {"ok": False, "error": "trashed item not found"}
    if tpath.is_dir():
        base_name = name or tpath.name.split("--", 1)[0] or "Restored folder"
        dest = free_dir(root, base_name)
        try:
            os.replace(tpath, dest)
        except OSError:
            return {"ok": False, "error": "could not restore folder"}
        new_rel = _rel_of(row, dest)
        if tab in TAB_COLORS:
            meta = _load_folder_meta()
            cm = _conn_meta(meta, cid)
            cm["tabs"][new_rel] = tab
            _save_folder_meta(meta)
        return {"ok": True, "kind": "folder", "rel": new_rel, "name": dest.name}
    src = SheetSource.of(tpath)
    if src is None:
        return {"ok": False, "error": "not a sheet"}
    dest_folder = _under(root, target_folder) if target_folder else root
    if dest_folder is None or not dest_folder.is_dir():
        dest_folder = root
    base_stem = name or src.title().split("--", 1)[0] or "Restored sheet"
    try:
        moved = _relocate(src, dest_folder, free_stem(dest_folder, base_stem))
    except OSError:
        return {"ok": False, "error": "could not restore sheet"}
    return {"ok": True, "kind": "sheet", "rel": _rel_of(row, moved.data_path), "title": moved.title()}

# ---------- DEX skins: same read-only shelf as ROSEDOC MED ----------
SKIN_DEFAULT = "cc.dex"
SKIN_CODE_RE = re.compile(r"[a-z0-9]+\.[a-z0-9]{3}")
SKIN_NAME_RE = re.compile(r"[A-Za-z0-9._-]{1,64}")
SKIN_FILE_RE = re.compile(r"(?:[A-Za-z0-9._-]+/)*[A-Za-z0-9._-]+")
SKIN_FILE_SUFFIXES = {".css", ".woff", ".woff2", ".ttf", ".otf", ".png", ".jpg", ".jpeg", ".gif", ".webp"}
SKIN_TYPES = {
    ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff": "font/woff",
    ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".png": "image/png",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
}


def builtin_skins() -> Path:
    env = os.environ.get("DECK_BUILTIN_SKINS", "").strip()
    if env:
        return Path(env).expanduser()
    # Inside the ROM collection, the desk's built-in skins sit beside Maker_CC.
    parents = ROOT.parents
    if len(parents) > 3:
        desk = parents[3] / "Maker_CC" / "ROM_DECK" / "skins"
        if (desk / "dsc-load.js").is_file():
            return desk
    # A parent .mypi/skins folder (inside a Surface) is used when it has skins.
    for p in parents:
        cand = p / ".mypi" / "skins"
        if (cand / "dsc-load.js").is_file():
            return cand
    # Standalone: bundled skins if any were added, otherwise the app's own look
    # (app.css falls back to the DEX_DARK values).
    return ROOT / "vendor" / "skins"


def skins_root() -> Path:
    """Installed skins + active.json. Read-only."""
    env = os.environ.get("DECK_HOST_SKINS", "").strip()
    if env:
        return Path(env).expanduser()
    local = os.environ.get("LOCALAPPDATA") or os.environ.get("HOME") or ""
    if local:
        return Path(local) / "DeckHost" / "skins"
    return builtin_skins()


def _skin_manifest(folder: Path) -> dict[str, Any] | None:
    try:
        man = json.loads((folder / "dsc.manifest").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(man, dict):
        return None
    code = str(man.get("code") or "").strip()
    name = str(man.get("name") or "").strip()
    if not SKIN_CODE_RE.fullmatch(code) or not SKIN_NAME_RE.fullmatch(name):
        return None
    return man


def skin_list() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for root, builtin in ((builtin_skins(), True), (skins_root(), False)):
        if not root.is_dir():
            continue
        for d in sorted(root.iterdir()):
            if not (d.is_dir() and d.name.lower().endswith(".dsc")):
                continue
            man = _skin_manifest(d)
            if man is None or man["code"] in seen:
                continue
            seen.add(man["code"])
            roms = sorted(p.stem for p in (d / "roms").glob("*.css")) if (d / "roms").is_dir() else []
            try:
                ver = int(man.get("version") or 1)
            except (TypeError, ValueError):
                ver = 1
            out.append({"code": man["code"], "name": man["name"], "scheme": str(man.get("scheme") or "dark"),
                        "preview": [str(c) for c in (man.get("preview") or [])][:8], "builtin": builtin,
                        "v": ver, "roms": roms, "_dir": d})
    return out


def skin_find(code: str) -> dict[str, Any] | None:
    return next((s for s in skin_list() if s["code"] == code), None)


def skin_public(s: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in s.items() if not k.startswith("_")}


def skin_active() -> dict[str, Any]:
    try:
        code = str(json.loads((skins_root() / "active.json").read_text(encoding="utf-8")).get("code") or "")
    except (OSError, ValueError, AttributeError):
        code = ""
    s = (skin_find(code) if code else None) or skin_find(SKIN_DEFAULT)
    if s:
        return skin_public(s)
    return {"code": SKIN_DEFAULT, "name": "DEX_DARK", "builtin": True, "roms": [], "v": 1}


def skin_file(code: str, rel: str) -> Path | None:
    if not SKIN_CODE_RE.fullmatch(code) or not SKIN_FILE_RE.fullmatch(rel):
        return None
    if ".." in rel.split("/") or "\\" in rel or rel.startswith("/"):
        return None
    sk = skin_find(code)
    if sk is None:
        return None
    base = sk["_dir"].resolve()
    target = (base / rel).resolve()
    try:
        target.relative_to(base)
    except ValueError:
        return None
    if not target.is_file() or target.suffix.lower() not in SKIN_FILE_SUFFIXES:
        return None
    return target


def serve_skin(handler: Any, path: str) -> bool:
    """GET /skins/list | /skins/active | /skins/dsc-load.js | /skins/<code>/<file>."""
    if path == "/skins/list":
        handler._json(200, {"ok": True, "active": skin_active(), "skins": [skin_public(x) for x in skin_list()]})
        return True
    if path == "/skins/active":
        handler._json(200, {"ok": True, "skin": skin_active()})
        return True
    if path == "/skins/spell/spell.js":
        f = builtin_skins() / "spell" / "spell.js"
        if f.is_file():
            handler._bytes(200, SKIN_TYPES[".js"], f.read_bytes())
            return True
        handler._bytes(200, SKIN_TYPES[".js"], b"/* spell helper optional */")
        return True
    if path == "/skins/dsc-load.js":
        f = builtin_skins() / "dsc-load.js"
        if not f.is_file():
            handler.send_error(404, "skin file")
            return True
        handler._bytes(200, SKIN_TYPES[".js"], f.read_bytes())
        return True
    if not path.startswith("/skins/"):
        return False
    parts = path[len("/skins/"):].split("/", 1)
    if len(parts) != 2:
        return False
    code, rel = parts
    f = skin_file(code, rel)
    if f is None:
        if SKIN_CODE_RE.fullmatch(code):
            handler.send_error(404, "skin file")
            return True
        return False
    handler._bytes(200, SKIN_TYPES.get(f.suffix.lower(), "application/octet-stream"), f.read_bytes())
    return True


# ---------- http ----------
class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".svg": "image/svg+xml", ".js": "text/javascript"}

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt: str, *args: Any) -> None:
        pass

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def _json(self, code: int, obj: Any) -> None:
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _bytes(self, code: int, kind: str, raw: bytes) -> None:
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _body(self) -> dict[str, Any]:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0 or n > 2 * MAX_TEXT + 100_000:
            return {}
        try:
            data = json.loads(self.rfile.read(n).decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}

    def do_GET(self) -> None:
        url = urlparse(self.path)
        path = url.path
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        if path == "/api/health":
            return self._json(200, {"ok": True, "sku": SKU, "t": int(time.time())})
        if path == "/api/tree":
            with LOCK:
                return self._json(200, tree_view(q.get("c")))
        if path == "/api/browse":
            with LOCK:
                return self._json(200, browse(q.get("c"), q.get("rel")))
        if path == "/api/folders":
            with LOCK:
                res = all_folders(q.get("c", ""))
            return self._json(200 if res.get("ok") else 400, res)
        if path == "/api/sheet":
            with LOCK:
                res = open_sheet(q.get("c", ""), q.get("rel", ""))
            return self._json(200 if res.get("ok") else 400, res)
        if path.startswith("/skins/") and serve_skin(self, path):
            return
        if path.startswith("/api/"):
            return self._json(404, {"ok": False, "error": "no such call"})
        if path in ("/server.py",) or path.endswith(".py"):
            return self.send_error(404)
        return super().do_GET()

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        body = self._body()
        with LOCK:
            if path == "/api/save":
                res = save_sheet(str(body.get("c") or ""), str(body.get("rel") or ""), body.get("text"), body.get("notes"),
                                 body.get("rev"), body.get("widths"))
                if res.get("_code"):
                    return self._json(int(res.pop("_code")), res)
            elif path == "/api/new":
                res = new_sheet(str(body.get("c") or ""), str(body.get("folder") or ""), str(body.get("name") or ""),
                                str(body.get("text") or ""))
            elif path == "/api/rename":
                res = rename_sheet(str(body.get("c") or ""), str(body.get("rel") or ""), str(body.get("name") or ""))
            elif path == "/api/move":
                res = move_sheet(str(body.get("c") or ""), str(body.get("rel") or ""), str(body.get("folder") or ""))
            elif path == "/api/delete":
                res = delete_sheet(str(body.get("c") or ""), str(body.get("rel") or ""))
            elif path == "/api/folder":
                res = new_folder(str(body.get("c") or ""), str(body.get("folder") or ""), str(body.get("name") or ""))
            elif path == "/api/duplicate":
                res = duplicate_sheet(str(body.get("c") or ""), str(body.get("rel") or ""))
            elif path == "/api/folder/rename":
                res = rename_folder(str(body.get("c") or ""), str(body.get("rel") or ""), str(body.get("name") or ""))
            elif path == "/api/folder/delete":
                res = delete_folder(str(body.get("c") or ""), str(body.get("rel") or ""), str(body.get("mode") or "unfile"))
            elif path == "/api/folder/meta":
                res = set_folder_meta(str(body.get("c") or ""), body.get("rel"), body.get("tab"), body.get("collapsed"), body.get("order"))
            elif path == "/api/restore":
                res = restore_item(str(body.get("c") or ""), str(body.get("trash") or ""), str(body.get("folder") or ""), str(body.get("name") or ""), str(body.get("tab") or ""))
            elif path == "/api/export":
                res = export_values(str(body.get("c") or ""), str(body.get("rel") or ""), body.get("text"))
            else:
                return self._json(404, {"ok": False, "error": "no such call"})
        self._json(200 if res.get("ok") else 400, res)


def bind_refusal(host: str) -> str:
    """Slice 0 has no LAN passphrase lock, so it only ever binds loopback."""
    if host in LOOPBACK_HOSTS:
        return ""
    return f"SHEET: refusing to bind {host}. Slice 0 is loopback only (no LAN lock yet)."


def main() -> None:
    why = bind_refusal(HOST)
    if why:
        print(why, file=sys.stderr, flush=True)
        raise SystemExit(2)
    SHEETS.mkdir(parents=True, exist_ok=True)
    httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"SHEET (working name) · {SKU} · http://{HOST}:{PORT}/ (loopback)", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
