/* SHEET (working name) · cc.sht: the model, formulas, CSV/TSV round-trip, sort/filter, paste, sidecar.
   Pure: no files, no server. Run: node tests/test_grid.js */
const path = require("path");
const assert = require("assert");
const G = require(path.join(__dirname, "..", "prod", "sht_sys", "grid.js"));

function sheetOf(csv) { return G.fileAdapter.load(csv, "csv", null); }
function val(s, a1) {
  const m = /^([A-Z]+)(\d+)$/.exec(a1);
  return G.evaluate(s)[parseInt(m[2], 10) - 1][G.colIndex(m[1])];
}

// --- CSV / TSV round-trip ---
const tricky = 'Game,Note,Net\n"Wire, Garden","says ""hi""",2960\nMoon,"two\nlines",2140\n';
const rows = G.parseDelimited(tricky, ",");
assert.deepStrictEqual(rows[1], ["Wire, Garden", 'says "hi"', "2960"]);
assert.deepStrictEqual(rows[2], ["Moon", "two\nlines", "2140"]);
assert.strictEqual(G.toDelimited(rows, ","), tricky, "csv round-trips byte for byte");
const tsv = "a\tb\n1\t\"x\ty\"\n";
assert.strictEqual(G.toDelimited(G.parseDelimited(tsv, "\t"), "\t"), tsv, "tsv round-trips");
assert.deepStrictEqual(G.parseDelimited("a,b\r\n1,2\r\n", ","), [["a", "b"], ["1", "2"]], "CRLF in, rows out");
assert.deepStrictEqual(G.parseDelimited("\ufeffa,b\n", ","), [["a", "b"]], "BOM dropped");
assert.deepStrictEqual(G.parseDelimited("a,\n", ","), [["a", ""]], "trailing empty cell kept");
const s0 = sheetOf(tricky);
assert.strictEqual(G.fileAdapter.save(s0, "csv"), tricky, "adapter save = same CSV");
assert.strictEqual(s0.cols.length, 3);
assert.strictEqual(s0.rows.length, 2);

// --- numbers and types ---
assert.strictEqual(G.parseNumber("$33,636"), 33636);
assert.strictEqual(G.parseNumber("8.8%"), 0.088);
assert.strictEqual(G.parseNumber("-$1.50"), -1.5);
assert.strictEqual(G.parseNumber("(12)"), -12);
assert.strictEqual(G.parseNumber("1,23"), null);
assert.strictEqual(G.parseNumber("Wire"), null);
assert.strictEqual(G.commitValue("currency", "$2,960"), "2960");
assert.strictEqual(G.commitValue("percent", "7.5"), "0.075", "a bare number in a percent column is percent");
assert.strictEqual(G.commitValue("percent", "7.5%"), "0.075");
assert.strictEqual(G.commitValue("text", "$2,960"), "$2,960", "text keeps what was typed");
assert.strictEqual(G.commitValue("number", "=A2*2"), "=A2*2", "formulas kept");
assert.strictEqual(G.formatValue(0.075, "percent"), "7.5%");
assert.strictEqual(G.formatValue(33636, "currency"), "$33,636.00");
assert.strictEqual(G.formatValue(-1.5, "currency"), "-$1.50");
assert.strictEqual(G.formatValue(1234567.891, "number"), "1,234,567.891");
assert.strictEqual(G.editText("0.075", "percent"), "7.5%");

// --- formulas ---
const k = sheetOf([
  "Game,Units,Net,Hold",
  "Wire Garden,4,2960,0.088",
  "Moon Pawnshop,2,2140,0.091",
  "Static Hour,6,1380,0.057",
  "Total,=SUM(B2:B4),=SUM(C2:C4),\"=ROUND(AVERAGE(D2:D4),3)\"",
].join("\n"));
assert.strictEqual(val(k, "B5"), 12);
assert.strictEqual(val(k, "C5"), 6480);
assert.strictEqual(val(k, "D5"), 0.079);
k.rows.push(["", "=C2/B2", "=MAX(C2:C4)-MIN(C2:C4)", "=COUNT(A2:D4)"]);
assert.strictEqual(val(k, "B6"), 740);
assert.strictEqual(val(k, "C6"), 1580);
assert.strictEqual(val(k, "D6"), 9, "COUNT counts numbers only");
k.rows.push(["=1+2*3-4/2", "=-(2+3)*2", "=A2+1", "=B2/0"]);
assert.strictEqual(val(k, "A7"), 5, "precedence");
assert.strictEqual(val(k, "B7"), -10, "unary minus and parens");
assert.deepStrictEqual(val(k, "C7"), { error: "#VALUE!" }, "text in arithmetic");
assert.deepStrictEqual(val(k, "D7"), { error: "#DIV/0!" });
k.rows.push(["=FOO(1)", "=A8", "=SUM(B2:B4", "=round(2.345,2)"]);
assert.deepStrictEqual(val(k, "A8"), { error: "#NAME?" });
assert.deepStrictEqual(val(k, "B8"), { error: "#NAME?" }, "error passes through a ref");
assert.deepStrictEqual(val(k, "C8"), { error: "#ERROR!" }, "bad syntax");
assert.strictEqual(val(k, "D8"), 2.35, "lower-case names and ROUND half up");
k.rows.push(["=B9", "=A9", "=$C$2+C$3", "=SUM(C2:C4,100)"]);
assert.deepStrictEqual(val(k, "A9"), { error: "#CYCLE!" });
assert.strictEqual(val(k, "C9"), 5100, "absolute refs read like plain refs");
assert.strictEqual(val(k, "D9"), 6580, "SUM takes a range and a number");
assert.strictEqual(G.displayGrid(k)[4][1], "12");
k.cols[2].type = "currency";
assert.strictEqual(G.displayGrid(k)[4][2], "$6,480.00", "formula results take the column type");

// --- sort and filter ---
const st = sheetOf("Game,Net\nB,20\nA,\nC,5\nD,100\n");
G.sortRows(st, 1, "asc");
assert.deepStrictEqual(st.rows.map(r => r[0]), ["C", "B", "D", "A"], "numbers ascending, blanks last");
G.sortRows(st, 1, "desc");
assert.deepStrictEqual(st.rows.map(r => r[0]), ["D", "B", "C", "A"], "descending keeps blanks last");
G.sortRows(st, 0, "asc");
assert.deepStrictEqual(st.rows.map(r => r[0]), ["A", "B", "C", "D"], "text sort");
assert.deepStrictEqual(G.filterRows(st, "", null), [0, 1, 2, 3]);
assert.deepStrictEqual(G.filterRows(st, "d", null), [3], "filter matches any cell, any case");
assert.deepStrictEqual(G.filterRows(st, "10", null), [3], "filter matches shown numbers");
assert.strictEqual(st.cols[0].name, "Game", "sort never moves the header row");

// --- rows and columns ---
const rc = sheetOf("A,B,C\n1,2,3\n4,5,6\n");
G.insertRow(rc, 1); assert.deepStrictEqual(rc.rows[1], ["", "", ""]);
G.deleteRow(rc, 1); assert.deepStrictEqual(rc.rows.map(r => r[0]), ["1", "4"]);
G.moveRow(rc, 1, 0); assert.deepStrictEqual(rc.rows.map(r => r[0]), ["4", "1"]);
G.insertCol(rc, 1); assert.deepStrictEqual(rc.rows[0], ["4", "", "5", "6"]); assert.strictEqual(rc.cols.length, 4);
G.moveCol(rc, 0, 3); assert.deepStrictEqual(rc.cols.map(c => c.name), ["", "B", "C", "A"]); assert.deepStrictEqual(rc.rows[0], ["", "5", "6", "4"]);
G.deleteCol(rc, 0); assert.deepStrictEqual(rc.cols.map(c => c.name), ["B", "C", "A"]);
G.setWidth(rc, 0, 5); assert.strictEqual(rc.cols[0].width, 40, "width has a floor");
G.setWidth(rc, 0, 210); assert.strictEqual(rc.cols[0].width, 210);

// --- paste a Google Sheets block, copy a block ---
const ps = G.blankSheet(2, 2);
ps.cols[1].type = "currency";
const fromSheets = "Game\tCoin-in\tHold %\nWire Garden\t$33,636\t8.8%\nNight Market\t$15,135\t7.4%\n";
const box = G.pasteBlock(ps, 0, 0, fromSheets);
assert.deepStrictEqual(box, { r0: 0, c0: 0, r1: 2, c1: 2 });
assert.strictEqual(ps.cols.length, 3, "paste grows columns");
assert.deepStrictEqual(ps.cols.map(c => c.name), ["Game", "Coin-in", "Hold %"], "pasting on row 1 fills the header");
assert.deepStrictEqual(ps.rows[0], ["Wire Garden", "33636", "8.8%"], "currency column stores the number");
assert.strictEqual(val(ps, "C2"), 0.088, "text column still counts as a number in formulas");
const quoted = G.pasteBlock(G.blankSheet(1, 1), 1, 0, '"two\nlines"\tx\n');
assert.deepStrictEqual(quoted, { r0: 1, c0: 0, r1: 1, c1: 1 }, "a quoted cell with a newline stays one cell");
assert.strictEqual(G.copyBlock(ps, 1, 0, 2, 1), "Wire Garden\t$33,636.00\nNight Market\t$15,135.00", "copy gives what you see");
assert.deepStrictEqual(G.valuesTable(k)[4].slice(0, 4), ["Total", "12", "6480", "0.079"], "export: values, formulas worked out");

// --- the .md sidecar: notes + column types, widths and column notes (front matter, never JSON) ---
const sc = sheetOf("Game,Net win,Hold %\nWire,2960,0.088\n");
assert.strictEqual(G.fileAdapter.sidecar(sc, false), null, "no sidecar for a plain sheet");
sc.cols[1].type = "currency";
sc.cols[2].type = "percent";
sc.cols[0].width = 160;
sc.cols[1].note = "Coin-in minus payouts: \"net\" for the week";
sc.notes = "# KPI review\n\nWeek 12, mock data.";
const md = G.fileAdapter.sidecar(sc, false);
assert.ok(md.indexOf("---\nsheet: cc.sht\ncolumns:\n  - name: Game\n    type: text\n    width: 160\n") === 0, md);
assert.ok(md.indexOf('    note: "Coin-in minus payouts: \\"net\\" for the week"') > 0, "note quoted in YAML");
assert.ok(md.trim().slice(0, 1) !== "{" && md.indexOf('{"') < 0, "not JSON");
assert.ok(/\n---\n\n# KPI review\n\nWeek 12, mock data.\n$/.test(md), "notes body after the front matter");
const back = G.fileAdapter.load(G.fileAdapter.save(sc, "csv"), "csv", md);
assert.deepStrictEqual(back.cols.map(c => [c.name, c.type, c.width, c.note]), sc.cols.map(c => [c.name, c.type, c.width, c.note]), "sidecar round-trips");
assert.strictEqual(back.notes, sc.notes);
assert.strictEqual(G.fileAdapter.save(back, "csv"), "Game,Net win,Hold %\nWire,2960,0.088\n", "CSV untouched by notes");
const kept = G.fileAdapter.load("a\n1\n", "csv", "---\nsheet: cc.sht\nowner: someone\ncolumns:\n  - name: a\n    type: number\n    later: thing\n---\n");
assert.strictEqual(kept.cols[0].type, "number");
const again = G.buildSidecar(kept);
assert.ok(again.indexOf("owner: someone") > 0 && again.indexOf("    later: thing") > 0, "unknown keys are kept");
assert.strictEqual(G.parseSidecar("just text\n").body, "just text\n", "a sidecar with no front matter is all notes");
const emptied = G.fileAdapter.load("a\n", "csv", "---\nsheet: cc.sht\ncolumns:\n  - name: a\n    type: text\n    width: 120\n---\n");
assert.strictEqual(emptied.notes, "", "empty notes");
assert.ok(G.fileAdapter.sidecar(emptied, true) !== null, "a sidecar that exists keeps being written");

const trail = sheetOf("a,b\n1,2\n,\n3,4\n,\n,\n");
assert.strictEqual(G.fileAdapter.save(trail, "csv"), "a,b\n1,2\n,\n3,4\n", "trailing blank rows are not saved; inner blank rows are");
assert.strictEqual(G.fileAdapter.save(G.blankSheet(3, 0), "tsv"), "A\tB\tC\n", "a new sheet is one header line");

// polish dec16: a Total row (formula over a multi-row range) stays put when sorting; no #CYCLE!
const tot = sheetOf("Game,Units\nB,2\nA,9\nC,4\nTotal,=SUM(B2:B4)\n");
G.sortRows(tot, 1, "desc");
assert.deepStrictEqual(tot.rows.map(r => r[0]), ["A", "C", "B", "Total"], "Total row stays at the bottom (desc)");
assert.strictEqual(val(tot, "B5"), 15, "total still sums the data after sort");
G.sortRows(tot, 0, "asc");
assert.deepStrictEqual(tot.rows.map(r => r[0]), ["A", "B", "C", "Total"], "Total row stays at the bottom (text asc)");
const fenced = sheetOf("k,v\nb,2\na,1\nTotal,=SUM(B2:B3)\nz,9\ny,8\n");
G.sortRows(fenced, 0, "asc");
assert.deepStrictEqual(fenced.rows.map(r => r[0]), ["a", "b", "Total", "y", "z"], "rows below a Total row sort on their own; the Total row never moves");
assert.ok(!G.isTotalsRow(["x", "=B2*C2", "=SUM(B2:D2)"]), "row-wise formulas are not a totals row");

// batch dec16: per-column decimals (Auto keeps the old rule), saved with the column in the .md
assert.strictEqual(G.formatValue(0.92, "percent"), "92%", "auto percent");
assert.strictEqual(G.formatValue(0.915, "percent"), "91.5%", "auto percent keeps a decimal");
assert.strictEqual(G.formatValue(0.92, "percent", 1), "92.0%", "1 decimal");
assert.strictEqual(G.formatValue(0.915, "percent", 0), "92%", "0 decimals rounds");
assert.strictEqual(G.formatValue(1234.5, "currency", 0), "$1,235", "currency 0");
assert.strictEqual(G.formatValue(2, "number", 2), "2.00", "number 2");
assert.strictEqual(G.formatValue(2.345, "text", 1), "2.3", "a number in a text column");
const dec = sheetOf("a,b\n0.5,x\n");
dec.cols[0].type = "percent"; dec.cols[0].decimals = 1;
const side = G.fileAdapter.sidecar(dec, false);
assert.ok(/decimals: 1/.test(side), "decimals written");
const decBack = G.fileAdapter.load("a,b\n0.5,x\n", "csv", side);
assert.strictEqual(decBack.cols[0].decimals, 1, "decimals read back");
assert.strictEqual(G.displayGrid(decBack)[1][0], "50.0%", "decimals shown");
assert.ok(!/decimals/.test(G.fileAdapter.sidecar(sheetOf("a\n1\n"), true)), "auto writes no decimals line");
assert.strictEqual(G.clone(decBack).cols[0].decimals, 1, "clone keeps decimals");
// a zeroed new sheet: one blank column, saved as one empty header line, loads back the same
const z = G.blankSheet(1, 0); z.cols[0].name = "";
assert.strictEqual(G.fileAdapter.save(z, "csv"), "\n");
const zl = G.fileAdapter.load("\n", "csv", null);
assert.deepStrictEqual([zl.cols.length, zl.cols[0].name, zl.rows.length], [1, "", 0]);

// --- Proof fix: Text -> Percent keeps human numbers (15 -> 15%, not 1,500%) ---
assert.strictEqual(G.textToPercentRaw('15'), '0.15', 'plain 15 stored as ratio 0.15');
assert.strictEqual(G.textToPercentRaw('50'), '0.5', 'plain 50 stored as ratio 0.5');
assert.strictEqual(G.textToPercentRaw('15%'), '15%', 'value already written with % kept');
assert.strictEqual(G.textToPercentRaw('0.15%'), '0.15%', '0.15% kept');
assert.strictEqual(G.textToPercentRaw('abc'), 'abc', 'non-number kept');
assert.strictEqual(G.textToPercentRaw('=A1*2'), '=A1*2', 'formula kept');
assert.strictEqual(G.textToPercentRaw(''), '', 'blank kept');
const pctSheet = { cols: [{ name: 'Vals', type: 'percent', decimals: 0 }], rows: [['15'], ['50'], ['15%'], ['0.15%']].map(function (v) { return [G.textToPercentRaw(v[0])]; }) };
const pctVals = G.evaluate(pctSheet);
assert.deepStrictEqual([1, 2, 3].map(function (r) { return G.formatValue(pctVals[r][0], 'percent', 0); }), ['15%', '50%', '15%'], 'Text 15, 50, 15% display as 15%, 50%, 15% in Percent');
assert.strictEqual(G.formatValue(pctVals[4][0], 'percent', 2), '0.15%', '0.15% stays 0.15% with 2 decimals');
assert.deepStrictEqual(pctSheet.rows.map(function (r) { return r[0]; }), ['0.15', '0.5', '15%', '0.15%'], 'stored cells after conversion');
// undo snapshot taken before the type change restores the exact raw text
const beforePct = { cols: [{ name: 'Vals', type: 'text' }], rows: [['15'], ['50'], ['15%'], ['0.15%']] };
const undoSnap = G.clone(beforePct);
beforePct.rows.forEach(function (r) { r[0] = G.textToPercentRaw(r[0]); }); beforePct.cols[0].type = 'percent';
assert.deepStrictEqual(undoSnap.rows.map(function (r) { return r[0]; }), ['15', '50', '15%', '0.15%'], 'undo snapshot keeps original raw strings');
assert.strictEqual(undoSnap.cols[0].type, 'text', 'undo snapshot keeps Text type');

console.log("test_grid.js ok");
