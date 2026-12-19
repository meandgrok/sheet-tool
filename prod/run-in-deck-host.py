#!/usr/bin/env python3
"""SHEET (working name) → The Deck Host. Loopback only."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

PROD = Path(__file__).resolve().parent
SYS = PROD / "sht_sys"
# The desk host lives in the ROM collection and is not shipped here.
# DECK_HOST may point at its deck_host.py; otherwise look for it beside the
# collection root (prod -> SHEET -> Maker_CC -> collection root).
_DECK_ENV = os.environ.get("DECK_HOST", "").strip()
if _DECK_ENV:
    DECK = Path(_DECK_ENV)
elif len(PROD.parents) > 2:
    DECK = PROD.parents[2] / "Maker_CC" / "ROM_DECK" / "shell" / "deck_host.py"
else:
    DECK = PROD / "deck_host.py"
PORT = os.environ.get("SHT_PORT", "43197")
URL = f"http://127.0.0.1:{PORT}/"
HEALTH = f"http://127.0.0.1:{PORT}/api/health"


def main() -> int:
    if not (SYS / "server.py").is_file():
        print("server missing", file=sys.stderr)
        return 1
    if not DECK.is_file():
        print(f"Deck Host missing: {DECK}", file=sys.stderr)
        return 1
    cmd = [
        sys.executable, str(DECK),
        "--title", "SHEET (working name)",
        "--profile", "desk",
        "--width", os.environ.get("SHT_WIDTH", "1180"),
        "--height", os.environ.get("SHT_HEIGHT", "780"),
        "--url", URL,
        "--health", HEALTH,
        "--health-timeout", "20",
        "--spawn", f"{sys.executable} server.py",
        "--spawn-cwd", str(SYS),
    ]
    print("SHEET (working name) · cc.sht · Deck Host")
    return subprocess.call(cmd)


if __name__ == "__main__":
    raise SystemExit(main())
