<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/banner/rosecell-banner-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/banner/rosecell-banner-light.png">
  <img alt="roseCELL: A small, tidy spreadsheet that keeps your notes beside your tables." src="docs/banner/rosecell-banner-light.png" width="100%">
</picture>

# SHEET · cc.sht

**Early-stage production — runs.**

A small local spreadsheet by Dani and Grok · ALICE_BOX ([alicebox.io](https://alicebox.io), [dani@alicebox.io](mailto:dani@alicebox.io)), shared as part of [me & grok](https://github.com/meandgrok).

SHEET is a small spreadsheet whose files stay plain and readable anywhere. A
sheet is an ordinary CSV (or TSV) file. Its notes live in a same-name `.md`
file beside it: YAML front matter holds the column types, widths, decimal
places, and column notes, and the rest of the file is the sheet's notes as
Markdown, shown with a Markdown renderer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/rosecell-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/rosecell-light.png">
  <img alt="roseCELL showing a cottage garden planner spreadsheet with plants, locations, blooming months, and notes." src="docs/screenshots/rosecell-light.png" width="100%">
</picture>

The name still carries "(working name)" in the app's title bar; it is kept as
it is in the source for now.

Port: **43197** (loopback only, `127.0.0.1`). There is no LAN lock yet, so the
server refuses to bind to any other address.

## What it does

- **Grid:** the header row (row 1, the column names) and the row numbers stay
  put while you scroll. Add, delete, and move rows and columns, and drag a
  column's right edge to resize it.
- **Column types:** Text, Number, Percent, and Currency. Right-click a column
  letter or name to choose Auto, 0, 1, or 2 decimal places.
- **Formulas:** start with `=`. Supports `+ - * /`, cell references (`B2`,
  `$B$2`), ranges (`B2:B9`), and `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT`,
  and `ROUND`. Row 1 is the header row, as in a Google Sheet.
- **Sort and filter:** sort a column up or down; the Filter box shows only the
  rows that contain the text you type.
- **Paste and copy:** paste a block from Google Sheets, and copy a block out as
  you see it. **Export CSV** writes `<name>.values.csv` beside the sheet, with
  formulas worked out.
- **Keys:** arrows (Shift to select), Enter / Tab, F2 to edit, Esc to cancel,
  Delete to clear, Ctrl+Z / Ctrl+Y, Ctrl+S.
- **Notes:** a notes pane for the sheet, open when it has text and closed when
  it is empty. `# ` to `###### ` at the start of a line makes a heading,
  `- ` a bullet, and `**bold**` and `*italic*` format as you type.
- **Column notes:** the ✎ on a column letter (or **Note**). They show when you
  hover the column header.
- **Files:** the shelf on the left lists the sheets in the chosen connection
  (a folder). Right-click a sheet for **Rename…**, **Move to…**, and
  **Delete…**; right-click the list for **New sheet…** and **New folder…**.
  Drag a sheet onto a folder to move it. A sheet's notes file and its
  `.values.csv` export move with it. Delete asks first, then moves the files
  into a `.sht-trash` folder, so nothing is erased. A name that is taken
  becomes "Name 2", "Name 3"; a blank new name becomes "Untitled sheet".
- Saves by itself a moment after each change.

Not yet: tabs, charts, a `.rosesheet` container, and a LAN copy.

## Quick start

Python 3.9 or newer. The server uses only the Python standard library, and the
page is plain HTML, CSS, and JavaScript, so nothing needs to be installed.
Node.js is only needed to run the JavaScript tests.

From the repository root:

```
python run-standalone.py
```

This starts the server and opens [http://127.0.0.1:43197/](http://127.0.0.1:43197/)
in your browser. Use `python run-standalone.py --no-open` to start it without
opening a browser, and press Ctrl+C to stop it. On Windows, `run.bat` does the
same thing.

You can also start the server directly:

```
python prod/sht_sys/server.py
```

then open [http://127.0.0.1:43197/](http://127.0.0.1:43197/) yourself.

Set `SHT_PORT` to use a port other than 43197.

## Where data lives

A fresh copy starts with an empty shelf. Sheets you make are saved in the
repository's own `store/` folder, which is created on first start:

| Path | What it is |
|---|---|
| `store/sheets/` | SHEET's own connection: new sheets (`.csv` / `.tsv`), their `.md` notes, and `.values.csv` exports |
| `store/sheets/.sht-trash/` | sheets deleted in the app, kept until removed |
| `store/widths/` | column widths for sheets whose `.md` was not written by SHEET |
| `store/place.cfg` | where the shelf was last left (connection, folder, last sheet) |

`SHT_STORE` can point the store somewhere else. `store/` is ignored by git,
so your sheets stay on your own computer.

## Shared libraries and skins

SHEET can use two shared resources from the Pocket ROM Surface it came from:

- **cabs**, the shared connections list, which lets the shelf also show
  folders registered with the file cabinet. The built-in **SHEET** connection
  always points at this app's own `store/sheets/`.
- **DEX skins**, the shared skin loader (`/skins/dsc-load.js`) that paints the
  desk skin and adds the shared text right-click menu.

The shared library is looked up in this order: `MYPI_ROOT`, the shared root
named by a parent `mypi.yaml`, then a parent `.mypi/libs/cabs` folder. Inside
a Surface, the shared copy is used. In a standalone checkout with no shared
folder above it, SHEET uses the bundled copy in `prod/sht_sys/vendor/cabs/`
(with vendored PyYAML). With no shared connections list, the shelf simply shows
SHEET's own folder.

Skins are looked up from `DECK_BUILTIN_SKINS`, then the ROM desk's built-in
skins folder in the collection, then a parent `.mypi/skins` folder. Standalone,
no skins are bundled: the skin loader is simply absent, and the page uses its
own built-in DEX_DARK colours, so everything still works.

## Tests

From the repository root:

```
python -m pytest -q tests
node tests/test_grid.js
node tests/test_refs.js
```

## Running inside a ROM desk

Inside the Pocket ROM desk this app came from, SHEET opens as a desk-sized
window (1180×780) through the desk's window host. `prod/run-in-deck-host.py`
is kept for that setup; the desk host is not part of this repository, and
`DECK_HOST` can point at its `deck_host.py`. On its own, use
`run-standalone.py` as above.

## Layout

| Path | What it is |
|---|---|
| `run-standalone.py` | starts the server and opens it in the browser |
| `run.bat` | Windows launcher that calls `run-standalone.py` |
| `rom.manifest` | window and port description for the ROM desk host |
| `prod/sht_sys/server.py` | loopback-only HTTP server; `SheetSource` owns every path rule (data file, notes file, export) |
| `prod/sht_sys/grid.js` | the model, formulas, CSV/TSV, sort/filter, paste, and the `.md` sidecar; no DOM |
| `prod/sht_sys/app.js`, `index.html`, `app.css` | the page |
| `prod/sht_sys/page.js` | the Markdown renderer for the notes pane |
| `prod/sht_sys/vendor/cabs/` | bundled copy of the shared cabinet library, with vendored PyYAML |
| `prod/run-in-deck-host.py` | launcher for the ROM desk window host (not included here) |
| `tests/` | Python and Node tests |
| `store/` | local data, created on first start (see above) |
