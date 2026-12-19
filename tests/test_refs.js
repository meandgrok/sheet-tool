/* SHEET (working name) · cc.sht: fixes dec16 - formula references follow inserted and deleted rows and columns.
   Run: node tests/test_refs.js */
const path = require("path");
const assert = require("assert");
const fs = require("fs");
const G = require(path.join(__dirname, "..", "prod", "sht_sys", "grid.js"));

const csv = "Game,Vol,Units,Coin-in,Net win,Hold %\n" +
  "Wire Garden,High,4,100,10,=E2/D2\n" +
  "Moon Pawnshop,Med,2,200,20,=E3/D3\n" +
  "Static Hour,Low,6,300,30,=E4/D4\n" +
  "Night Market,Med,3,400,40,=$E$5/D5\n" +
  "Total,,=SUM(C2:C5),=SUM(D2:D5),=SUM(E2:E5),\"=ROUND(E6/D6,3)\"\n";
function load() { return G.fileAdapter.load(csv, "csv", null); }
function raw(s, r, c) { return G.getRaw(s, r - 1, c); }
function shown(s, r, c) { const v = G.evaluate(s)[r - 1][c]; return v && v.error ? v.error : v; }
function formulas(s, r) { return s.rows[r - 2].slice(); }

// --- delete a row inside the ranges: ranges shrink, refs below move up, no #CYCLE! / #DIV/0! ---
let s = load();
G.deleteRow(s, 2); // sheet row 4 (Static Hour)
assert.deepStrictEqual(formulas(s, 5), ["Total", "", "=SUM(C2:C4)", "=SUM(D2:D4)", "=SUM(E2:E4)", "=ROUND(E5/D5,3)"]);
assert.strictEqual(raw(s, 4, 5), "=$E$4/D4", "$ refs move too and keep their $");
assert.strictEqual(raw(s, 2, 5), "=E2/D2", "refs above the deleted row stay");
assert.strictEqual(shown(s, 5, 2), 9, "units total after delete");
assert.strictEqual(shown(s, 5, 5), 0.1, "hold % total after delete");

// --- insert a row inside the ranges: ranges grow ---
s = load();
G.insertRow(s, 1); // new sheet row 3
assert.deepStrictEqual(formulas(s, 7).slice(2), ["=SUM(C2:C6)", "=SUM(D2:D6)", "=SUM(E2:E6)", "=ROUND(E7/D7,3)"]);
assert.strictEqual(raw(s, 6, 5), "=$E$6/D6");
assert.strictEqual(shown(s, 7, 2), 15);

// --- insert straight before the first row of a range: the range moves, it does not grow (as in other spreadsheets) ---
s = load();
s.rows.push(["x", "", "=SUM(C3:C5)", "", "", ""]);
G.insertRow(s, 1); // new sheet row 3, straight before C3
assert.strictEqual(raw(s, 8, 2), "=SUM(C4:C6)", "range starting at the insert moves down");

// --- insert a column right of B: columns from C on move right, totals follow ---
s = load();
G.insertCol(s, 2);
assert.deepStrictEqual(formulas(s, 6), ["Total", "", "", "=SUM(D2:D5)", "=SUM(E2:E5)", "=SUM(F2:F5)", "=ROUND(F6/E6,3)"]);
assert.strictEqual(raw(s, 2, 6), "=F2/E2");
assert.strictEqual(shown(s, 6, 3), 15, "units total after column insert");
assert.strictEqual(shown(s, 6, 6), 0.1);

// --- insert a column left of a range start: the range moves right ---
s = load();
G.insertCol(s, 0);
assert.strictEqual(raw(s, 6, 3), "=SUM(D2:D5)");

// --- delete a column a range spans: the range shrinks ---
s = load();
s.rows[4][1] = "=SUM(C2:E2)";
G.deleteCol(s, 3); // column D
assert.strictEqual(raw(s, 6, 1), "=SUM(C2:D2)", "range shrinks when a column inside goes");
assert.strictEqual(raw(s, 6, 3), "=SUM(D2:D5)", "E moves to D");

// --- a deleted single ref becomes #REF! ---
s = load();
s.rows[4][1] = "=C2+E6";
G.deleteRow(s, 0); // sheet row 2
assert.strictEqual(raw(s, 5, 1), "=#REF!+E5", "deleted cell ref -> #REF!, the other ref moves up");
assert.strictEqual(shown(s, 5, 1), "#REF!");
s = load();
s.rows[4][1] = "=D3*2";
G.deleteCol(s, 3);
assert.strictEqual(raw(s, 6, 1), "=#REF!*2", "deleted column ref -> #REF!");
assert.strictEqual(shown(s, 6, 1), "#REF!");

// --- a range whose only line is deleted becomes #REF! ---
s = load();
s.rows[4][1] = "=SUM(C4:E4)";
G.deleteRow(s, 2);
assert.strictEqual(raw(s, 5, 1), "=SUM(#REF!)");

// --- text that only looks like a ref, and non-formula cells, are left alone ---
assert.strictEqual(G.adjustFormula("SUM(C2:C5)+LOG10(D3)+2", "row", "delete", 3), "SUM(C2:C4)+LOG10(#REF!)+2", "names ending in digits are not refs");
assert.strictEqual(G.adjustFormula("c2 + C2", "col", "insert", 0), "D2 + D2", "lower-case refs move and become upper-case");
s = load();
s.rows[1][1] = "C2";
G.deleteRow(s, 0);
assert.strictEqual(raw(s, 2, 1), "C2", "plain text is not touched");

// --- undo keeps working: the caller snapshots before the change (checked by round trip through save) ---
s = load();
G.deleteRow(s, 2);
const back = G.fileAdapter.load(G.fileAdapter.save(s, "csv"), "csv", null);
assert.strictEqual(raw(back, 5, 2), "=SUM(C2:C4)", "adjusted formulas are what gets saved");

// --- fixes dec16b: & joins text, and an error goes through it ---
s = load();
s.rows[0][4] = '=B2&C2';
assert.strictEqual(shown(s, 2, 4), raw(s, 2, 1) + raw(s, 2, 2), "& joins two cells as text");
s.rows[1][4] = '=B2&#REF!';
assert.strictEqual(shown(s, 3, 4), "#REF!", "=B2&#REF! shows #REF!, not #ERROR!");
s.rows[2][4] = '=#REF!&B2';
assert.strictEqual(shown(s, 4, 4), "#REF!", "#REF! on the left goes through & too");
s = load();
s.rows[0][4] = '=B2&C2';
G.deleteCol(s, 2); // column C
assert.strictEqual(raw(s, 2, 3), '=B2&#REF!', "deleted ref in a join becomes #REF!");
assert.strictEqual(shown(s, 2, 3), "#REF!", "the cell shows #REF!");

// --- fixes dec16c: references follow a sort ---
function loadSort() {
  return G.fileAdapter.load("Game,Units,Total\nWire Garden,4,=B2*10\nMoon Pawnshop,2,=B3*10\nStatic Hour,6,=B4*10\nNight Market,3,=B5*10\nTotal,=SUM(B2:B5),=SUM(C2:C5)\nBelow,,=A2&C2\n", "csv", null);
}
s = loadSort();
G.sortRows(s, 1, "desc"); // Units: Static Hour, Wire Garden, Night Market, Moon Pawnshop
assert.deepStrictEqual(s.rows.map(function (r) { return r[0]; }), ["Static Hour", "Wire Garden", "Night Market", "Moon Pawnshop", "Total", "Below"]);
assert.strictEqual(raw(s, 3, 2), "=B3*10", "Wire Garden's formula follows its row");
assert.strictEqual(raw(s, 4, 2), "=B4*10", "Night Market's formula follows its row");
assert.strictEqual(shown(s, 4, 2), 30, "Night Market still shows its own 30");
assert.strictEqual(raw(s, 7, 2), "=A3&C3", "a formula below the sorted rows follows the cells it pointed at");
assert.strictEqual(shown(s, 7, 2), "Wire Garden40");
assert.strictEqual(raw(s, 6, 1), "=SUM(B2:B5)", "a totals range over the sorted block stays");
assert.strictEqual(shown(s, 6, 1), 15);
s = loadSort();
G.sortRows(s, 0, "asc");
assert.strictEqual(shown(s, 3, 2), 30, "Night Market keeps its own total after sort by name");
assert.strictEqual(shown(s, 7, 2), "Wire Garden40");

// --- fixes dec16c: references follow row up/down and column left/right ---
s = loadSort();
G.moveRow(s, 0, 1); // Wire Garden down: rows 2 and 3 swap
assert.strictEqual(raw(s, 3, 2), "=B3*10", "the moved row's own-row formula moves with it");
assert.strictEqual(raw(s, 2, 2), "=B2*10", "the row it swapped with follows too");
assert.strictEqual(raw(s, 7, 2), "=A3&C3", "a formula elsewhere follows the moved cell");
assert.strictEqual(shown(s, 7, 2), "Wire Garden40");
s = loadSort();
G.moveRow(s, 3, 0); // Night Market up to the top
assert.strictEqual(raw(s, 2, 2), "=B2*10");
assert.strictEqual(shown(s, 2, 2), 30);
assert.strictEqual(raw(s, 3, 2), "=B3*10", "Wire Garden moved down one");
assert.strictEqual(raw(s, 7, 2), "=A3&C3");
s = loadSort();
G.moveCol(s, 1, 2); // Units right, Total takes its place
assert.deepStrictEqual(s.cols.map(function (c) { return c.name; }), ["Game", "Total", "Units"]);
assert.strictEqual(raw(s, 2, 1), "=C2*10", "a formula that moved with its column points at the moved Units");
assert.strictEqual(raw(s, 6, 2), "=SUM(C2:C5)", "the totals range follows the moved column");
assert.strictEqual(raw(s, 6, 1), "=SUM(B2:B5)", "the other totals range follows its column");
assert.strictEqual(shown(s, 6, 2), 15);
assert.strictEqual(shown(s, 6, 1), 150);
assert.strictEqual(raw(s, 7, 1), "=A2&B2", "a formula elsewhere follows the moved columns");

// --- fixes dec16c: quoted text in formulas ---
s = G.fileAdapter.load("a,b,c\nx,2,=B2&\" / \"&A2\ny,3,=\"x\"&A3\nz,4,=\"say \"\"hi\"\"\"&B4\nw,5,=\"B2\"&B5\n", "csv", null);
assert.strictEqual(shown(s, 2, 2), "2 / x", '=B2&" / "&A2');
assert.strictEqual(shown(s, 3, 2), "xy", '="x"&C2 style');
assert.strictEqual(shown(s, 4, 2), 'say "hi"4', '"" is one quote');
G.deleteRow(s, 0);
assert.strictEqual(raw(s, 4, 2), '="B2"&B4', "text in quotes is not moved as a ref");
s = G.fileAdapter.load("a,b\nx,=\"open\n", "csv", null);
assert.strictEqual(shown(s, 2, 1), "#ERROR!", "an unclosed quote is still #ERROR!");

console.log("test_refs.js ok");
