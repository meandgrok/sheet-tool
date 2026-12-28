"""Proof gate 74fa12d follow-up: column-type popover contrast & borders, #ERR badge contrast, borderless overflow.

Runs roseCELL standalone on a scratch store and a free port, in Orbital Obsidian and Solar Alabaster,
and measures computed styles in Chromium (Playwright). Skipped when Playwright is not installed.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

try:
    from playwright.sync_api import sync_playwright
except Exception:  # pragma: no cover
    sync_playwright = None

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / "prod" / "sht_sys" / "server.py"
THEMES = {
    "obsidian": {"code": "cc.dex", "name": "DEX_DARK", "scheme": "dark", "roms": [], "v": 2},
    "alabaster": {"code": "cc.dxl", "name": "DEX_LIGHT", "scheme": "light", "roms": [], "v": 2},
}


def _skins_dir():
    env = os.environ.get("DECK_BUILTIN_SKINS", "").strip()
    if env and (Path(env) / "dsc-load.js").is_file():
        return Path(env)
    for cand in (
        ROOT.parent / "rosewood-os" / "skins",
        Path("/workspace/blitz-20261227/rosewood-os/skins"),
    ):
        if (cand / "dsc-load.js").is_file():
            return cand
    return None


def _free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


# Contrast of every visible text node (and placeholders) inside a root element, WCAG 2 relative luminance.
CONTRAST_JS = r"""
(rootSel) => {
  const root = document.querySelector(rootSel);
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', {willReadFrequently: true});
  const parse = (c) => { cx.clearRect(0,0,1,1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0,0,1,1);
    const d = cx.getImageData(0,0,1,1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (fg, bg) => fg.slice(0,3).map((v, i) => v * fg[3] + bg[i] * (1 - fg[3]));
  const lum = (c) => { const f = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const bgOf = (el) => { const stack = []; let n = el; while (n && n.nodeType === 1) { stack.push(n); n = n.parentElement; }
    let bg = [255, 255, 255];
    for (let i = stack.length - 1; i >= 0; i--) { const c = parse(getComputedStyle(stack[i]).backgroundColor); if (c[3] > 0) bg = over(c, bg); }
    return bg; };
  const ratio = (fg, bg) => { const L1 = lum(fg), L2 = lum(bg); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); };
  const opacityOf = (el) => { let op = 1, n = el; while (n && n.nodeType === 1) { op *= parseFloat(getComputedStyle(n).opacity); n = n.parentElement; } return op; };
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  while (walker.nextNode()) {
    const t = walker.currentNode; const txt = t.textContent.trim(); if (!txt) continue;
    const el = t.parentElement; if (!el || seen.has(el) || !el.getClientRects().length) continue; seen.add(el);
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden') continue;
    const bg = bgOf(el); const c = parse(cs.color);
    const fg = over([c[0], c[1], c[2], c[3] * opacityOf(el)], bg);
    const cls = typeof el.className === 'string' ? el.className : el.tagName;
    out.push({ text: txt, cls: cls || el.tagName, ratio: Math.round(ratio(fg, bg) * 100) / 100 });
  }
  for (const inp of root.querySelectorAll('input[placeholder]')) {
    if (!inp.getClientRects().length || inp.value) continue;
    const cs = getComputedStyle(inp, '::placeholder'); const bg = bgOf(inp);
    const c = parse(cs.color); const fg = over([c[0], c[1], c[2], c[3] * opacityOf(inp)], bg);
    out.push({ text: 'placeholder ' + inp.placeholder, cls: 'placeholder', ratio: Math.round(ratio(fg, bg) * 100) / 100 });
  }
  return out;
}
"""

STYLE_JS = r"""
(sel) => { const e = document.querySelector(sel); const c = getComputedStyle(e);
  const transparent = (v) => v === 'transparent' || /rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)/.test(v) || /\/\s*0\s*\)/.test(v);
  return { borderWidth: c.borderTopWidth, borderStyle: c.borderTopStyle, borderColor: c.borderTopColor,
           borderTransparent: transparent(c.borderTopColor) || c.borderTopStyle === 'none' || parseFloat(c.borderTopWidth) === 0,
           bg: c.backgroundColor, bgTransparent: transparent(c.backgroundColor), boxShadow: c.boxShadow }; }
"""


@unittest.skipIf(sync_playwright is None, "playwright not installed")
class HigProofGateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.skins = _skins_dir()
        if cls.skins is None:
            raise unittest.SkipTest("Rosewood built-in skins not found")
        cls.tmp = tempfile.mkdtemp(prefix="rosecell-hig-")
        sheets = Path(cls.tmp) / "sheets"
        sheets.mkdir()
        (sheets / "Harbor Ledger.csv").write_text("Item,Qty,Price\nRope,3,12.5\nLantern oil,8,4.25\nSail cloth,2,48\n", encoding="utf-8")
        cls.port = _free_port()
        env = dict(os.environ, SHT_STORE=cls.tmp, SHT_PORT=str(cls.port), DECK_BUILTIN_SKINS=str(cls.skins))
        cls.proc = subprocess.Popen([sys.executable, str(SERVER)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.time() + 15
        while time.time() < deadline:
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{cls.port}/api/health", timeout=1).read()
                break
            except Exception:
                time.sleep(0.2)
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch()

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=5)
        except Exception:
            cls.proc.kill()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def open_page(self, skin):
        ctx = self.browser.new_context(viewport={"width": 1180, "height": 780})
        ctx.add_init_script("localStorage.setItem('dsc-pick:cc.sht', %s)" % json.dumps(json.dumps(THEMES[skin])))
        pg = ctx.new_page()
        pg.goto(f"http://127.0.0.1:{self.port}/")
        pg.wait_for_timeout(1000)
        pg.click(".sheet-item >> text=Harbor Ledger")
        pg.wait_for_timeout(600)
        self.assertEqual(pg.evaluate("document.documentElement.getAttribute('data-dsc-skin')"), THEMES[skin]["code"])
        return ctx, pg

    def popover_samples(self, pg, col):
        pg.locator(f'thead th[data-col="{col}"]').click()
        pg.click("#btnType")
        pg.wait_for_timeout(350)
        self.assertFalse(pg.evaluate("document.getElementById('typePopover').hidden"))
        rows = pg.evaluate(CONTRAST_JS, "#typePopover")
        styles = {s: pg.evaluate(STYLE_JS, s) for s in (
            "#typePopover .type-opt:not(.selected)", "#typePopover .type-opt.selected",
            "#typePopover .unit-chip", "#typePopover .stepper")}
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(150)
        return rows, styles

    def test_column_type_popover_text_contrast_aa_in_both_skins(self):
        for skin in THEMES:
            ctx, pg = self.open_page(skin)
            try:
                # Text column (decimals + unit rows unavailable) and, after switching, a Number column (both enabled).
                rows, _ = self.popover_samples(pg, 0)
                pg.locator('thead th[data-col="1"]').click()
                pg.click("#btnType")
                pg.wait_for_timeout(300)
                pg.click('#typePopover .type-opt[data-type="number"]')
                pg.wait_for_timeout(400)
                more, _ = self.popover_samples(pg, 1)
                rows += more
                self.assertGreater(len(rows), 15, rows)
                texts = {r["text"] for r in rows}
                for needed in ("Column Type", "Text", "Number", "Decimals", "Unit", "s"):
                    self.assertIn(needed, texts)
                low = [r for r in rows if r["ratio"] < 4.5]
                self.assertEqual(low, [], f"{skin}: column-type popover text below 4.5:1: {low}")
            finally:
                ctx.close()

    def test_column_type_popover_options_and_stepper_are_borderless_ghosts(self):
        for skin in THEMES:
            ctx, pg = self.open_page(skin)
            try:
                _, styles = self.popover_samples(pg, 0)
                for sel in ("#typePopover .type-opt:not(.selected)", "#typePopover .type-opt.selected", "#typePopover .unit-chip"):
                    st = styles[sel]
                    self.assertTrue(st["borderTransparent"], f"{skin}: {sel} has a visible border {st}")
                    self.assertEqual(st["boxShadow"], "none", f"{skin}: {sel} {st}")
                self.assertTrue(styles["#typePopover .type-opt:not(.selected)"]["bgTransparent"], styles)
                step = styles["#typePopover .stepper"]
                self.assertEqual(step["boxShadow"], "none", f"{skin}: stepper keeps a keycap shadow {step}")
                # quiet hairline only: the rim must be translucent, never full ink
                self.assertFalse(step["borderColor"].startswith("rgb("), f"{skin}: stepper rim is full ink {step}")
            finally:
                ctx.close()

    def test_err_badge_contrast_aa_in_both_skins(self):
        for skin in THEMES:
            ctx, pg = self.open_page(skin)
            try:
                pg.locator('td[data-r="3"][data-c="2"]').click()
                pg.keyboard.type("=1/0")
                pg.keyboard.press("Enter")
                pg.wait_for_timeout(500)
                self.assertEqual(pg.locator(".err-badge").count(), 1)
                rows = [r for r in pg.evaluate(CONTRAST_JS, "body") if r["cls"] == "err-badge"]
                self.assertTrue(rows)
                for r in rows:
                    self.assertGreaterEqual(r["ratio"], 4.5, f"{skin}: #ERR badge {r}")
            finally:
                ctx.close()

    def test_overflow_button_is_borderless_ghost_at_rest(self):
        for skin in THEMES:
            ctx, pg = self.open_page(skin)
            try:
                pg.mouse.move(600, 700)
                pg.wait_for_timeout(200)
                rest = pg.evaluate(STYLE_JS, "#btnMore")
                self.assertTrue(rest["borderTransparent"], f"{skin}: overflow border at rest {rest}")
                self.assertTrue(rest["bgTransparent"], f"{skin}: overflow background at rest {rest}")
                pg.hover("#btnMore")
                pg.wait_for_timeout(250)
                hov = pg.evaluate(STYLE_JS, "#btnMore")
                self.assertTrue(hov["borderTransparent"], f"{skin}: overflow border on hover {hov}")
                self.assertFalse(hov["bgTransparent"], f"{skin}: overflow shows no hover surface {hov}")
            finally:
                ctx.close()


if __name__ == "__main__":
    unittest.main()
