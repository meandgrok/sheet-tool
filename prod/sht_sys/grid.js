/* SHEET (working name) · cc.sht
   The sheet model, kept apart from where it is stored.
   A sheet is { cols: [{ name, type, width, note }], rows: [[raw, ...], ...], notes, meta }.
   Row 1 in a formula is the header row, so data starts at row 2 (the same as a
   Google Sheet with a header line). The CSV/TSV adapter and the .md sidecar are
   one storage adapter; a DATBOX bins-as-tables adapter can fill the same model later. */
(function (root) {
  "use strict";

  var TYPES = ["text", "number", "percent", "tag", "check", "formula", "currency"];
  var DEFAULT_WIDTH = 120;
  var MIN_WIDTH = 40;
  var MAX_WIDTH = 800;

  // ---------- delimited text (CSV / TSV) ----------
  function parseDelimited(text, delim) {
    var src = String(text == null ? "" : text);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    var rows = [];
    var row = [];
    var cell = "";
    var i = 0;
    var quoted = false;
    var any = false;
    while (i < src.length) {
      var ch = src[i];
      if (quoted) {
        if (ch === '"') {
          if (src[i + 1] === '"') { cell += '"'; i += 2; continue; }
          quoted = false; i += 1; continue;
        }
        cell += ch; i += 1; continue;
      }
      if (ch === '"' && cell === "") { quoted = true; any = true; i += 1; continue; }
      if (ch === delim) { row.push(cell); cell = ""; any = true; i += 1; continue; }
      if (ch === "\r" || ch === "\n") {
        row.push(cell); rows.push(row); row = []; cell = ""; any = false;
        if (ch === "\r" && src[i + 1] === "\n") i += 1;
        i += 1; continue;
      }
      cell += ch; any = true; i += 1;
    }
    if (any || cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function quoteCell(value, delim) {
    var s = String(value == null ? "" : value);
    if (s.indexOf(delim) >= 0 || s.indexOf('"') >= 0 || s.indexOf("\n") >= 0 || s.indexOf("\r") >= 0) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function toDelimited(rows, delim) {
    return rows.map(function (r) {
      return r.map(function (c) { return quoteCell(c, delim); }).join(delim);
    }).join("\n") + "\n";
  }

  // ---------- the model ----------
  function colLetter(i) {
    var s = "";
    var n = i + 1;
    while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }

  function colIndex(letters) {
    var n = 0;
    for (var i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
  }

  function blankCol(i) {
    return { name: colLetter(i), type: "text", width: DEFAULT_WIDTH, note: "" };
  }

  function fromTable(table) {
    var t = table && table.length ? table : [[]];
    var width = 0;
    t.forEach(function (r) { if (r.length > width) width = r.length; });
    if (width === 0) width = 1;
    var head = t[0] || [];
    var cols = [];
    for (var c = 0; c < width; c++) {
      var col = blankCol(c);
      col.name = head[c] != null ? String(head[c]) : "";
      cols.push(col);
    }
    var rows = t.slice(1).map(function (r) {
      var out = [];
      for (var c2 = 0; c2 < width; c2++) out.push(r[c2] != null ? String(r[c2]) : "");
      return out;
    });
    return { cols: cols, rows: rows, notes: "", meta: {} };
  }

  function toTable(sheet) {
    var head = sheet.cols.map(function (c) { return c.name; });
    return [head].concat(sheet.rows.map(function (r) { return r.slice(); }));
  }

  function blankSheet(ncols, nrows) {
    var cols = [];
    for (var c = 0; c < ncols; c++) cols.push(blankCol(c));
    var rows = [];
    for (var r = 0; r < nrows; r++) { var row = []; for (var k = 0; k < ncols; k++) row.push(""); rows.push(row); }
    return { cols: cols, rows: rows, notes: "", meta: {} };
  }

  function clone(sheet) {
    return {
      cols: sheet.cols.map(function (c) { return { name: c.name, type: c.type, width: c.width, note: c.note || "", decimals: c.decimals, extra: c.extra ? Object.assign({}, c.extra) : undefined }; }),
      rows: sheet.rows.map(function (r) { return r.slice(); }),
      notes: sheet.notes || "",
      meta: Object.assign({}, sheet.meta || {})
    };
  }

  // grid coordinates: r 0 = header row (column names), r >= 1 = data row r-1
  function getRaw(sheet, r, c) {
    if (c < 0 || c >= sheet.cols.length) return "";
    if (r === 0) return sheet.cols[c].name;
    var row = sheet.rows[r - 1];
    return row && row[c] != null ? row[c] : "";
  }

  function setRaw(sheet, r, c, value) {
    if (r === 0) { sheet.cols[c].name = String(value); return; }
    while (sheet.rows.length < r) sheet.rows.push(sheet.cols.map(function () { return ""; }));
    sheet.rows[r - 1][c] = String(value);
  }

  function insertRow(sheet, at) {
    var row = sheet.cols.map(function () { return ""; });
    at = Math.max(0, Math.min(at, sheet.rows.length));
    sheet.rows.splice(at, 0, row);
    adjustRefs(sheet, "row", "insert", at + 2); // data index at is sheet row at + 2
  }
  function deleteRow(sheet, at) {
    if (at < 0 || at >= sheet.rows.length) return;
    sheet.rows.splice(at, 1);
    adjustRefs(sheet, "row", "delete", at + 2);
  }
  function moveRow(sheet, from, to) {
    if (from < 0 || from >= sheet.rows.length || to < 0 || to >= sheet.rows.length) return false;
    var before = sheet.rows.slice();
    var r = sheet.rows.splice(from, 1)[0];
    sheet.rows.splice(to, 0, r);
    remapRefs(sheet, "row", lineMap(before, sheet.rows, 2));
    return true;
  }
  function insertCol(sheet, at) {
    at = Math.max(0, Math.min(at, sheet.cols.length));
    sheet.cols.splice(at, 0, blankCol(sheet.cols.length));
    sheet.cols[at].name = "";
    sheet.rows.forEach(function (r) { r.splice(at, 0, ""); });
    adjustRefs(sheet, "col", "insert", at);
  }
  function deleteCol(sheet, at) {
    if (sheet.cols.length <= 1 || at < 0 || at >= sheet.cols.length) return;
    sheet.cols.splice(at, 1);
    sheet.rows.forEach(function (r) { r.splice(at, 1); });
    adjustRefs(sheet, "col", "delete", at);
  }
  function moveCol(sheet, from, to) {
    var n = sheet.cols.length;
    if (from < 0 || from >= n || to < 0 || to >= n) return false;
    var before = sheet.cols.slice();
    var c = sheet.cols.splice(from, 1)[0];
    sheet.cols.splice(to, 0, c);
    sheet.rows.forEach(function (r) { var v = r.splice(from, 1)[0]; r.splice(to, 0, v); });
    remapRefs(sheet, "col", lineMap(before, sheet.cols, 0));
    return true;
  }
  function setWidth(sheet, c, w) {
    sheet.cols[c].width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(w)));
  }

  // ---------- fixes dec16: formula references follow inserted and deleted rows and columns ----------
  // axis "row" or "col"; op "insert" (a new line before index `at`) or "delete" (the line at `at` goes).
  // Indexes are 0-based columns or 1-based sheet rows, as written in formulas.
  // Rules as in other spreadsheets: refs at or after an insert move by one; a deleted ref becomes #REF!;
  // a range grows when a line is inserted inside it (or straight before its first line) and shrinks when a
  // line inside it goes; a range whose every line is deleted becomes #REF!. $ stays as written.
  function shiftIndex(i, at, op, isStart, isEnd) {
    if (op === "insert") {
      if (isEnd) return i >= at ? i + 1 : i;       // range end: insert straight before the first line grows it
      return i >= at ? i + 1 : i;
    }
    if (isStart) return i > at ? i - 1 : i;        // range start on the deleted line moves to the next line
    if (isEnd) return i >= at ? i - 1 : i;
    return i > at ? i - 1 : i;
  }
  function adjustFormula(src, axis, op, at) {
    var re = /(\$?)([A-Za-z]{1,3})(\$?)(\d{1,6})(?:(:)(\$?)([A-Za-z]{1,3})(\$?)(\d{1,6}))?(?![A-Za-z0-9_(])/g;
    var out = "", last = 0, m;
    while ((m = re.exec(src))) {
      // not a ref when it is part of a longer word (e.g. inside a name)
      if (m.index > 0 && /[A-Za-z0-9_.]/.test(src.charAt(m.index - 1))) continue;
      if (inQuotes(src, m.index)) continue; // fixes dec16c: text in quotes is not a ref
      var text;
      var c1 = colIndex(m[2].toUpperCase()), r1 = parseInt(m[4], 10);
      if (m[5]) {
        var c2 = colIndex(m[7].toUpperCase()), r2 = parseInt(m[9], 10);
        var a = axis === "col" ? c1 : r1, b = axis === "col" ? c2 : r2;
        var lo = Math.min(a, b), hi = Math.max(a, b);
        if (op === "delete" && lo === at && hi === at) text = "#REF!";
        else {
          var nlo = op === "insert" ? (lo >= at ? lo + 1 : lo) : (lo > at ? lo - 1 : lo);
          var nhi = op === "insert" ? (hi >= at ? hi + 1 : hi) : (hi >= at ? hi - 1 : hi);
          var na = a <= b ? nlo : nhi, nb = a <= b ? nhi : nlo;
          var nc1 = axis === "col" ? na : c1, nr1 = axis === "row" ? na : r1;
          var nc2 = axis === "col" ? nb : c2, nr2 = axis === "row" ? nb : r2;
          text = m[1] + colLetter(nc1) + m[3] + nr1 + ":" + m[6] + colLetter(nc2) + m[8] + nr2;
        }
      } else {
        var v = axis === "col" ? c1 : r1;
        if (op === "delete" && v === at) text = "#REF!";
        else {
          var nv = op === "insert" ? (v >= at ? v + 1 : v) : (v > at ? v - 1 : v);
          text = m[1] + colLetter(axis === "col" ? nv : c1) + m[3] + (axis === "row" ? nv : r1);
        }
      }
      out += src.slice(last, m.index) + text;
      last = m.index + m[0].length;
    }
    return out + src.slice(last);
  }
  function adjustRefs(sheet, axis, op, at) {
    function fix(v) {
      v = String(v == null ? "" : v);
      return v.charAt(0) === "=" ? "=" + adjustFormula(v.slice(1), axis, op, at) : v;
    }
    sheet.cols.forEach(function (c) { c.name = fix(c.name); });
    sheet.rows.forEach(function (r) { for (var c = 0; c < r.length; c++) r[c] = fix(r[c]); });
  }

  // ---------- fixes dec16c: formula references follow a sort and row / column moves ----------
  // Where each line went: old index -> new index, in formula coordinates (sheet rows are 1-based, +2 from
  // the data index; columns 0-based). Lines are recognised by identity, so equal rows stay apart.
  function lineMap(before, after, base) {
    var m = {};
    before.forEach(function (line, i) {
      var j = after.indexOf(line);
      if (j >= 0) m[i + base] = j + base;
    });
    return m;
  }
  // As when cells are moved in other spreadsheets: a ref to a moved line points at that line's new place
  // (relative and $ refs alike); a ref in a moved line to its own line moves with it. A range whose lines
  // are still one block afterwards follows them; a range torn apart by the move stays as written.
  function remapFormula(src, axis, map) {
    function to(i) { return Object.prototype.hasOwnProperty.call(map, i) ? map[i] : i; }
    var re = /(\$?)([A-Za-z]{1,3})(\$?)(\d{1,6})(?:(:)(\$?)([A-Za-z]{1,3})(\$?)(\d{1,6}))?(?![A-Za-z0-9_(])/g;
    var out = "", last = 0, m;
    while ((m = re.exec(src))) {
      if (m.index > 0 && /[A-Za-z0-9_.]/.test(src.charAt(m.index - 1))) continue;
      if (inQuotes(src, m.index)) continue;
      var text = m[0];
      var c1 = colIndex(m[2].toUpperCase()), r1 = parseInt(m[4], 10);
      if (m[5]) {
        var c2 = colIndex(m[7].toUpperCase()), r2 = parseInt(m[9], 10);
        var a = axis === "col" ? c1 : r1, b = axis === "col" ? c2 : r2;
        var lo = Math.min(a, b), hi = Math.max(a, b), seen = {}, n = 0, mlo = Infinity, mhi = -Infinity, whole = true;
        for (var i = lo; i <= hi; i++) {
          var t = to(i);
          if (!seen[t]) { seen[t] = true; n += 1; }
          mlo = Math.min(mlo, t); mhi = Math.max(mhi, t);
        }
        if (mhi - mlo + 1 === hi - lo + 1 && n === hi - lo + 1) {
          var na = a <= b ? mlo : mhi, nb = a <= b ? mhi : mlo;
          text = m[1] + colLetter(axis === "col" ? na : c1) + m[3] + (axis === "row" ? na : r1) + ":" +
            m[6] + colLetter(axis === "col" ? nb : c2) + m[8] + (axis === "row" ? nb : r2);
        }
      } else {
        var v = axis === "col" ? c1 : r1, nv = to(v);
        text = m[1] + colLetter(axis === "col" ? nv : c1) + m[3] + (axis === "row" ? nv : r1);
      }
      out += src.slice(last, m.index) + text;
      last = m.index + m[0].length;
    }
    return out + src.slice(last);
  }
  // fixes dec16c: is position i inside a "quoted text" in a formula?
  function inQuotes(src, i) {
    var q = false;
    for (var k = 0; k < i; k++) if (src.charAt(k) === '"') q = !q;
    return q;
  }
  function remapRefs(sheet, axis, map) {
    var moved = false;
    Object.keys(map).forEach(function (k) { if (map[k] !== Number(k)) moved = true; });
    if (!moved) return;
    function fix(v) {
      v = String(v == null ? "" : v);
      return v.charAt(0) === "=" ? "=" + remapFormula(v.slice(1), axis, map) : v;
    }
    sheet.cols.forEach(function (c) { c.name = fix(c.name); });
    sheet.rows.forEach(function (r) { for (var c = 0; c < r.length; c++) r[c] = fix(r[c]); });
  }

  // ---------- numbers and types ----------
  function parseNumber(raw) {
    var s = String(raw == null ? "" : raw).trim();
    if (!s) return null;
    var neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
    var pct = false;
    if (s.charAt(s.length - 1) === "%") { pct = true; s = s.slice(0, -1).trim(); }
    if (s.charAt(0) === "-") { neg = !neg; s = s.slice(1).trim(); }
    if (s.charAt(0) === "$") s = s.slice(1).trim();
    if (s.charAt(0) === "-") { neg = !neg; s = s.slice(1).trim(); }
    if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?([eE][-+]?\d+)?$/.test(s) || !/\d/.test(s)) return null;
    var n = parseFloat(s.replace(/,/g, ""));
    if (!isFinite(n)) return null;
    if (pct) n = parseFloat((n / 100).toPrecision(12));
    return neg ? -n : n;
  }

  function tidy(n) {
    return String(parseFloat(n.toPrecision(12)));
  }

  // What a typed value becomes in a column of this type (the stored raw text).
  function parseCheck(raw) {
    var s = String(raw == null ? "" : raw).trim().toLowerCase();
    if (!s) return null;
    if (s === "true" || s === "yes" || s === "1" || s === "x" || s === "✓") return true;
    if (s === "false" || s === "no" || s === "0") return false;
    return null;
  }

  function commitValue(type, input, unit) {
    var s = String(input == null ? "" : input);
    if (s.charAt(0) === "=" || type === "text" || type === "tag" || type === "formula" || !type) return s;
    if (!s.trim()) return "";
    var t = s.trim();
    if (type === "check") {
      var b = parseCheck(t);
      return b === null ? s : (b ? "TRUE" : "FALSE");
    }
    if (type === "percent" && t.charAt(t.length - 1) !== "%") {
      var bare = parseNumber(t);
      return bare == null ? s : tidy(bare / 100);
    }
    if (unit && t.length > unit.length && t.slice(-unit.length).toLowerCase() === String(unit).toLowerCase()) {
      t = t.slice(0, -unit.length).trim();
    }
    var n = parseNumber(t);
    return n == null ? s : tidy(n);
  }

  function group(intStr) {
    return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function fixed(n, maxDec, minDec) {
    var s = Math.abs(n).toFixed(maxDec);
    if (s.indexOf(".") >= 0) {
      s = s.replace(/0+$/, "");
      var dot = s.indexOf(".");
      var dec = s.length - dot - 1;
      while (dec < minDec) { s += "0"; dec += 1; }
      if (s.charAt(s.length - 1) === ".") s = s.slice(0, -1);
    }
    var parts = s.split(".");
    return (n < 0 && parseFloat(s) !== 0 ? "-" : "") + group(parts[0]) + (parts[1] ? "." + parts[1] : "");
  }

  // decimals: a column's fixed places (0, 1 or 2); anything else = Auto (the type's own rule, as before)
  var DECIMALS = [0, 1, 2, 3, 4, 5, 6];
  function decimalsOf(d) {
    var n = typeof d === "number" ? d : (d === "" || d == null ? NaN : parseInt(d, 10));
    return DECIMALS.indexOf(n) >= 0 ? n : null;
  }
  function formatUnit(numStr, unit) {
    if (!unit) return numStr;
    var u = String(unit);
    if (u === "s" || u === "ms" || u === "%" || u === "×" || u === "x" || u.charAt(0) === "/") return numStr + u;
    return numStr + " " + u;
  }

  function formatValue(value, type, decimals, unit) {
    if (value == null || value === "") return "";
    if (type === "check") {
      var b = parseCheck(value);
      return b === null ? String(value) : (b ? "TRUE" : "FALSE");
    }
    if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
    if (typeof value === "string") return value;
    if (typeof value === "object" && value.error) return value.error;
    if (typeof value !== "number") return String(value);
    var d = decimalsOf(decimals);
    if (type === "percent") return (d == null ? fixed(value * 100, 2, 0) : fixed(value * 100, d, d)) + "%";
    if (type === "currency") {
      var s = d == null ? fixed(value, 2, 2) : fixed(value, d, d);
      return s.charAt(0) === "-" ? "-$" + s.slice(1) : "$" + s;
    }
    var out = d != null ? fixed(value, d, d) : (type === "number" || type === "formula" ? fixed(value, 4, 0) : tidy(value));
    return (type === "number" || type === "formula") && unit ? formatUnit(out, unit) : out;
  }

  // Column type changed to Percent: a plain number typed as text (15, 50) means 15%, 50%,
  // so store it as the ratio percent columns keep (0.15, 0.5). A value already written
  // with % (15%) already reads as a ratio. Formulas and non-numbers are left as they are.
  function textToPercentRaw(raw) {
    var s = String(raw == null ? "" : raw);
    var t = s.trim();
    if (!t || t.charAt(0) === "=") return s;
    var n = parseNumber(t);
    if (n == null) return s;
    if (t.indexOf("%") >= 0) return s;
    return tidy(n / 100);
  }

  // What the editor shows for a stored raw value.
  function editText(raw, type) {
    var s = String(raw == null ? "" : raw);
    if (s.charAt(0) === "=" || type !== "percent") return s;
    var n = parseNumber(s);
    return n == null ? s : tidy(n * 100) + "%";
  }

  // ---------- formulas ----------
  var FUNCS = ["SUM", "AVG", "AVERAGE", "MIN", "MAX", "COUNT", "ROUND", "IF"];

  var ERR_DETAILS = {
    "#DIV/0!": "Divide by zero",
    "#REF!": "Bad reference",
    "#NAME?": "Unknown function",
    "#CYCLE!": "Circular reference",
    "#VALUE!": "Invalid value",
    "#N/A": "Wrong number of arguments",
    "#ERROR!": "Check parentheses"
  };
  function errorDetail(code) { return ERR_DETAILS[code] || "Formula error"; }
  function err(code) { return { error: code }; }
  function isErr(v) { return v != null && typeof v === "object" && v.error; }

  function tokenize(src) {
    var out = [];
    var i = 0;
    while (i < src.length) {
      var ch = src[i];
      if (/\s/.test(ch)) { i += 1; continue; }
      var m = /^\$?([A-Za-z]{1,3})\$?(\d{1,6})(?::\$?([A-Za-z]{1,3})\$?(\d{1,6}))?(?![A-Za-z0-9_(])/.exec(src.slice(i));
      if (m) {
        if (m[3]) out.push({ t: "range", a: [colIndex(m[1].toUpperCase()), parseInt(m[2], 10)], b: [colIndex(m[3].toUpperCase()), parseInt(m[4], 10)] });
        else out.push({ t: "ref", c: colIndex(m[1].toUpperCase()), r: parseInt(m[2], 10) });
        i += m[0].length; continue;
      }
      m = /^(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?%?/.exec(src.slice(i));
      if (m) {
        var txt = m[0];
        var v = parseFloat(txt.replace("%", ""));
        if (txt.charAt(txt.length - 1) === "%") v = parseFloat((v / 100).toPrecision(12));
        out.push({ t: "num", v: v }); i += txt.length; continue;
      }
      m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i));
      if (m) { out.push({ t: "name", v: m[0].toUpperCase() }); i += m[0].length; continue; }
      var two = src.slice(i, i + 2);
      if (two === "<>" || two === "<=" || two === ">=") { out.push({ t: two }); i += 2; continue; }
      if ("+-*/^&(),=<>".indexOf(ch) >= 0) { out.push({ t: ch }); i += 1; continue; }
      if (ch === '"') { // fixes dec16c: "quoted text", "" is one quote
        var j = i + 1, str = "", closed = false;
        while (j < src.length) {
          if (src.charAt(j) === '"') {
            if (src.charAt(j + 1) === '"') { str += '"'; j += 2; continue; }
            closed = true; j += 1; break;
          }
          str += src.charAt(j); j += 1;
        }
        if (!closed) throw new Error("#ERROR!");
        out.push({ t: "str", v: str }); i = j; continue;
      }
      if (/^#REF!/i.test(src.slice(i))) { out.push({ t: "err", v: "#REF!" }); i += 5; continue; } // fixes dec16: a deleted ref
      throw new Error("#ERROR!");
    }
    return out;
  }

  function parseFormula(src) {
    var toks = tokenize(src);
    var p = 0;
    function peek() { return toks[p]; }
    function take(t) { if (!toks[p] || toks[p].t !== t) throw new Error("#ERROR!"); return toks[p++]; }
    function expr() {
      var left = concat();
      while (peek() && (peek().t === "=" || peek().t === "<>" || peek().t === "<" || peek().t === "<=" || peek().t === ">" || peek().t === ">=")) {
        var op = toks[p++].t; left = { k: "cmp", op: op, a: left, b: concat() };
      }
      return left;
    }
    function concat() {
      var left = arith();
      while (peek() && peek().t === "&") { p++; left = { k: "bin", op: "&", a: left, b: arith() }; }
      return left;
    }
    function arith() {
      var left = term();
      while (peek() && (peek().t === "+" || peek().t === "-")) { var op = toks[p++].t; left = { k: "bin", op: op, a: left, b: term() }; }
      return left;
    }
    function term() {
      var left = power();
      while (peek() && (peek().t === "*" || peek().t === "/")) { var op = toks[p++].t; left = { k: "bin", op: op, a: left, b: power() }; }
      return left;
    }
    function power() {
      var left = unary();
      if (peek() && peek().t === "^") { p++; left = { k: "bin", op: "^", a: left, b: power() }; }
      return left;
    }
    function unary() {
      if (peek() && (peek().t === "-" || peek().t === "+")) { var op = toks[p++].t; var a = unary(); return op === "-" ? { k: "neg", a: a } : a; }
      return atom();
    }
    function atom() {
      var tk = peek();
      if (!tk) throw new Error("#ERROR!");
      if (tk.t === "num") { p++; return { k: "num", v: tk.v }; }
      if (tk.t === "str") { p++; return { k: "str", v: tk.v }; }
      if (tk.t === "err") { p++; return { k: "bad", code: tk.v }; }
      if (tk.t === "ref") { p++; return { k: "ref", c: tk.c, r: tk.r }; }
      if (tk.t === "range") { p++; return { k: "range", a: tk.a, b: tk.b }; }
      if (tk.t === "(") { p++; var e = expr(); take(")"); return e; }
      if (tk.t === "name") {
        p++;
        var known = FUNCS.indexOf(tk.v) >= 0;
        if (!known && !(peek() && peek().t === "(")) return { k: "bad", code: "#NAME?" };
        take("(");
        var args = [];
        if (peek() && peek().t !== ")") {
          args.push(expr());
          while (peek() && peek().t === ",") { p++; args.push(expr()); }
        }
        take(")");
        if (!known) return { k: "bad", code: "#NAME?" };
        return { k: "fn", name: tk.v, args: args };
      }
      throw new Error("#ERROR!");
    }
    var tree = expr();
    if (p !== toks.length) throw new Error("#ERROR!");
    return tree;
  }

  // Evaluate every cell. Returns values[r][c] in grid coordinates (r 0 = header).
  function evaluate(sheet) {
    var nr = sheet.rows.length + 1;
    var nc = sheet.cols.length;
    var memo = {};
    var busy = {};
    function cellValue(r, c) {
      if (r < 0 || c < 0 || r >= nr || c >= nc) return "";
      var key = r + ":" + c;
      if (key in memo) return memo[key];
      if (busy[key]) return err("#CYCLE!");
      var raw = getRaw(sheet, r, c);
      var v;
      if (r > 0 && raw.charAt(0) === "=") {
        busy[key] = true;
        try { v = run(parseFormula(raw.slice(1))); }
        catch (e) { v = err(e && /^#/.test(e.message) ? e.message : "#ERROR!"); }
        busy[key] = false;
      } else if (r === 0) {
        v = raw;
      } else {
        var n = parseNumber(raw);
        v = n == null ? raw : n;
      }
      memo[key] = v;
      return v;
    }
    function refVal(c, r1) { // r1 is the 1-based sheet row
      if (r1 < 1 || c < 0 || c >= nc || r1 > nr) return r1 > nr && c >= 0 && c < nc ? "" : err("#REF!");
      return cellValue(r1 - 1, c);
    }
    function rangeVals(a, b) {
      var c0 = Math.min(a[0], b[0]), c1 = Math.max(a[0], b[0]);
      var r0 = Math.min(a[1], b[1]), r1 = Math.max(a[1], b[1]);
      if (c0 < 0 || r0 < 1) return [err("#REF!")];
      var out = [];
      for (var r = r0; r <= Math.min(r1, nr); r++) for (var c = c0; c <= Math.min(c1, nc - 1); c++) out.push(cellValue(r - 1, c));
      return out;
    }
    function num(v) {
      if (isErr(v)) throw new Error(v.error);
      if (v === "" || v == null) return 0;
      if (typeof v === "number") return v;
      throw new Error("#VALUE!");
    }
    function flat(args) {
      var out = [];
      args.forEach(function (a) {
        if (a.k === "range") out = out.concat(rangeVals(a.a, a.b).map(function (v) { return { v: v, fromRange: true }; }));
        else if (a.k === "ref") out.push({ v: refVal(a.c, a.r), fromRange: true });
        else out.push({ v: run(a), fromRange: false });
      });
      return out;
    }
    function nums(args) {
      var out = [];
      flat(args).forEach(function (x) {
        if (isErr(x.v)) throw new Error(x.v.error);
        if (typeof x.v === "number") out.push(x.v);
        else if (!x.fromRange) out.push(num(x.v));
      });
      return out;
    }
    function run(n) {
      switch (n.k) {
        case "num": return n.v;
        case "str": return n.v;
        case "bad": throw new Error(n.code);
        case "ref": { var v = refVal(n.c, n.r); if (isErr(v)) throw new Error(v.error); return v; }
        case "range": throw new Error("#VALUE!");
        case "neg": return -num(run(n.a));
        case "bin": {
          if (n.op === "&") { // errors from either side propagate (run throws them)
            var ta = run(n.a), tb = run(n.b);
            if (isErr(ta)) throw new Error(ta.error);
            if (isErr(tb)) throw new Error(tb.error);
            return (ta == null ? "" : String(ta)) + (tb == null ? "" : String(tb));
          }
          var a = num(run(n.a)), b = num(run(n.b));
          if (n.op === "+") return a + b;
          if (n.op === "-") return a - b;
          if (n.op === "*") return a * b;
          if (n.op === "^") return Math.pow(a, b);
          if (b === 0) throw new Error("#DIV/0!");
          return a / b;
        }
        case "cmp": {
          var ca = run(n.a), cb = run(n.b);
          if (isErr(ca)) throw new Error(ca.error);
          if (isErr(cb)) throw new Error(cb.error);
          if (n.op === "=") return ca == cb;
          if (n.op === "<>") return ca != cb;
          var na = typeof ca === "number" ? ca : num(ca);
          var nb = typeof cb === "number" ? cb : num(cb);
          if (n.op === "<") return na < nb;
          if (n.op === "<=") return na <= nb;
          if (n.op === ">") return na > nb;
          if (n.op === ">=") return na >= nb;
          return false;
        }
        case "fn": {
          if (n.name === "IF") {
            if (n.args.length < 2 || n.args.length > 3) throw new Error("#N/A");
            var cond = run(n.args[0]);
            if (isErr(cond)) throw new Error(cond.error);
            var truthy = typeof cond === "boolean" ? cond : (typeof cond === "number" ? cond !== 0 : (String(cond).toLowerCase() === "true"));
            return truthy ? run(n.args[1]) : (n.args.length === 3 ? run(n.args[2]) : "");
          }
          if (n.name === "ROUND") {
            if (n.args.length < 1 || n.args.length > 2) throw new Error("#N/A");
            var x = num(run(n.args[0]));
            var d = n.args.length > 1 ? Math.trunc(num(run(n.args[1]))) : 0;
            var f = Math.pow(10, d);
            return Math.sign(x) * Math.round(Math.abs(x) * f + 1e-9) / f;
          }
          if (n.name === "COUNT") {
            return flat(n.args).filter(function (x) { return typeof x.v === "number"; }).length;
          }
          var list = nums(n.args);
          if (n.name === "SUM") return list.reduce(function (s, v) { return s + v; }, 0);
          if (n.name === "AVERAGE" || n.name === "AVG") { if (!list.length) throw new Error("#DIV/0!"); return list.reduce(function (s, v) { return s + v; }, 0) / list.length; }
          if (n.name === "MIN") return list.length ? Math.min.apply(null, list) : 0;
          if (n.name === "MAX") return list.length ? Math.max.apply(null, list) : 0;
          throw new Error("#NAME?");
        }
      }
      throw new Error("#ERROR!");
    }
    var values = [];
    for (var r = 0; r < nr; r++) {
      var row = [];
      for (var c = 0; c < nc; c++) row.push(cellValue(r, c));
      values.push(row);
    }
    return values;
  }

  function displayGrid(sheet, values) {
    values = values || evaluate(sheet);
    return values.map(function (row, r) {
      return row.map(function (v, c) { return r === 0 ? String(v) : formatValue(v, sheet.cols[c].type, sheet.cols[c].decimals, sheet.cols[c].unit); });
    });
  }

  // ---------- sort and filter ----------
  // A totals row: a data row with a formula over a range that spans more than one row (=SUM(C2:C7)).
  // Sort never moves it; it fences the rows around it, so a Total row stays pinned under its table.
  function isTotalsRow(row) {
    return row.some(function (raw) {
      var s = String(raw == null ? "" : raw);
      if (s.charAt(0) !== "=") return false;
      var re = /\$?[A-Za-z]{1,3}\$?(\d{1,6}):\$?[A-Za-z]{1,3}\$?(\d{1,6})/g, m;
      while ((m = re.exec(s))) if (m[1] !== m[2]) return true;
      return false;
    });
  }

  function sortRows(sheet, col, dir) {
    var values = evaluate(sheet);
    var sign = dir === "desc" ? -1 : 1;
    function rank(v) { if (v === "" || v == null) return 2; if (typeof v === "number") return 0; return 1; }
    function cmpRows(x, y) {
      var rx = rank(x.v), ry = rank(y.v);
      if (rx !== ry) return rx - ry; // blanks last either way
      if (rx === 2) return x.i - y.i;
      var cmp;
      if (rx === 0) cmp = x.v - y.v;
      else cmp = String(isErr(x.v) ? x.v.error : x.v).localeCompare(String(isErr(y.v) ? y.v.error : y.v), undefined, { sensitivity: "base", numeric: true });
      return cmp !== 0 ? cmp * sign : x.i - y.i;
    }
    var out = [], block = [];
    function flush() { block.sort(cmpRows); block.forEach(function (o) { out.push(o.row); }); block = []; }
    sheet.rows.forEach(function (row, i) {
      if (isTotalsRow(row)) { flush(); out.push(row); }
      else block.push({ row: row, v: values[i + 1][col], i: i });
    });
    flush();
    var before = sheet.rows;
    sheet.rows = out;
    remapRefs(sheet, "row", lineMap(before, out, 2));
  }

  // Data row indexes (0-based) that match the quick filter. Empty query = all rows.
  function filterRows(sheet, query, display) {
    var q = String(query || "").trim().toLowerCase();
    var out = [];
    display = display || displayGrid(sheet);
    for (var i = 0; i < sheet.rows.length; i++) {
      if (!q) { out.push(i); continue; }
      var hit = display[i + 1].some(function (s) { return String(s).toLowerCase().indexOf(q) >= 0; });
      if (hit) out.push(i);
    }
    return out;
  }

  // ---------- clipboard ----------
  function clipRows(text) {
    var s = String(text == null ? "" : text);
    var rows = parseDelimited(s, "\t");
    while (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") rows.pop();
    return rows;
  }

  // Paste a TSV block with its top-left at grid cell (r, c). Grows rows and columns as needed.
  // Returns the block's bounds.
  function pasteBlock(sheet, r, c, text) {
    var block = clipRows(text);
    var h = block.length;
    var w = 0;
    block.forEach(function (row) { if (row.length > w) w = row.length; });
    while (sheet.cols.length < c + w) insertCol(sheet, sheet.cols.length);
    for (var i = 0; i < h; i++) {
      for (var j = 0; j < w; j++) {
        var v = block[i][j] != null ? block[i][j] : "";
        var rr = r + i, cc = c + j;
        if (rr === 0) setRaw(sheet, 0, cc, v);
        else setRaw(sheet, rr, cc, commitValue(sheet.cols[cc].type, v));
      }
    }
    return { r0: r, c0: c, r1: r + h - 1, c1: c + w - 1 };
  }

  function copyBlock(sheet, r0, c0, r1, c1, display) {
    display = display || displayGrid(sheet);
    var rows = [];
    for (var r = Math.min(r0, r1); r <= Math.max(r0, r1); r++) {
      var row = [];
      for (var c = Math.min(c0, c1); c <= Math.max(c0, c1); c++) row.push(display[r] && display[r][c] != null ? display[r][c] : "");
      rows.push(row);
    }
    return toDelimited(rows, "\t").replace(/\n$/, "");
  }

  // Values only (formulas worked out), plain numbers: for Export to CSV.
  function valuesTable(sheet) {
    var values = evaluate(sheet);
    return values.map(function (row) {
      return row.map(function (v) { return isErr(v) ? v.error : (typeof v === "number" ? tidy(v) : String(v)); });
    });
  }

  // ---------- the .md sidecar: YAML front matter + notes ----------
  var SIDE_KEYS = ["name", "type", "width", "note", "decimals", "unit", "align", "tags"];

  function yq(s) {
    s = String(s == null ? "" : s);
    if (s === "" || /^[\s]|[\s]$|[:#\[\]{},&*!|>'"%@`]|^[-?]|^(true|false|null|yes|no|on|off|~)$|^[-+]?[\d.]/i.test(s) || /[\n\r\t\\]/.test(s)) {
      return '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t") + '"';
    }
    return s;
  }

  function yv(raw) {
    var s = String(raw).trim();
    if (s.charAt(0) === '"') {
      var out = "";
      for (var i = 1; i < s.length; i++) {
        var ch = s[i];
        if (ch === "\\") { var nx = s[++i]; out += nx === "n" ? "\n" : nx === "r" ? "\r" : nx === "t" ? "\t" : nx; continue; }
        if (ch === '"') break;
        out += ch;
      }
      return out;
    }
    if (s.charAt(0) === "'") return s.slice(1, s.lastIndexOf("'") > 0 ? s.lastIndexOf("'") : s.length).replace(/''/g, "'");
    var hash = s.search(/\s#/);
    if (hash >= 0) s = s.slice(0, hash).trim();
    return s;
  }

  function splitSidecar(text) {
    var src = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    if (src.indexOf("---\n") !== 0) return { front: "", body: src };
    var end = src.indexOf("\n---", 3);
    if (end < 0) return { front: "", body: src };
    var after = src.indexOf("\n", end + 4);
    return { front: src.slice(4, end + 1), body: after < 0 ? "" : src.slice(after + 1).replace(/^\n/, "") };
  }

  // { meta: {top-level scalars}, columns: [{name,type,width,note, extra}], body }
  function parseSidecar(text) {
    var parts = splitSidecar(text);
    var meta = {};
    var columns = [];
    var inCols = false;
    var cur = null;
    parts.front.split("\n").forEach(function (line) {
      if (!line.trim() || /^\s*#/.test(line)) return;
      var top = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
      if (top) {
        inCols = top[1] === "columns" && top[2].trim() === "";
        if (!inCols) meta[top[1]] = yv(top[2]);
        cur = null;
        return;
      }
      if (!inCols) return;
      var item = /^\s*-\s+([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
      var more = /^\s+([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
      if (item) { cur = { extra: {} }; columns.push(cur); setKey(cur, item[1], item[2]); }
      else if (/^\s*-\s*$/.test(line)) { cur = { extra: {} }; columns.push(cur); }
      else if (more && cur) setKey(cur, more[1], more[2]);
    });
    function setKey(obj, k, v) {
      if (SIDE_KEYS.indexOf(k) >= 0) obj[k] = yv(v);
      else obj.extra[k] = yv(v);
    }
    return { meta: meta, columns: columns, body: parts.body };
  }

  // Apply a parsed sidecar to a sheet loaded from CSV. Columns are matched by position (index);
  // the name in the sidecar is only a label for people reading the file.
  function applySidecar(sheet, side) {
    sheet.notes = side.body.replace(/\n+$/, "");
    sheet.meta = Object.assign({}, side.meta);
    side.columns.forEach(function (sc, i) {
      var col = sheet.cols[i];
      if (!col) return;
      if (TYPES.indexOf(sc.type) >= 0) col.type = sc.type;
      var w = parseInt(sc.width, 10);
      if (isFinite(w)) col.width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, w));
      if (sc.note) col.note = String(sc.note);
      if (decimalsOf(sc.decimals) != null) col.decimals = decimalsOf(sc.decimals);
      if (sc.unit) col.unit = String(sc.unit);
      if (sc.align && ["auto", "left", "center", "right"].indexOf(sc.align) >= 0) col.align = sc.align;
      if (sc.tags) { try { col.tags = JSON.parse(sc.tags); } catch (e) {} }
      if (sc.extra && Object.keys(sc.extra).length) col.extra = sc.extra;
    });
    return sheet;
  }

  function sidecarNeeded(sheet) {
    if ((sheet.notes || "").trim()) return true;
    return sheet.cols.some(function (c) {
      return (c.type && c.type !== "text") || c.width !== DEFAULT_WIDTH || (c.note || "").trim() || decimalsOf(c.decimals) != null || (c.unit || "").trim() || (c.align && c.align !== "auto") || (c.tags && c.tags.length) || (c.extra && Object.keys(c.extra).length) || (sheet.meta && sheet.meta.tints);
    });
  }

  function buildSidecar(sheet) {
    var lines = ["---"];
    var meta = Object.assign({}, sheet.meta || {});
    meta.sheet = "cc.sht";
    Object.keys(meta).forEach(function (k) {
      if (k === "columns" || !/^[A-Za-z_][\w-]*$/.test(k)) return;
      lines.push(k + ": " + yq(meta[k]));
    });
    lines.push("columns:");
    sheet.cols.forEach(function (c) {
      lines.push("  - name: " + yq(c.name));
      lines.push("    type: " + (TYPES.indexOf(c.type) >= 0 ? c.type : "text"));
      lines.push("    width: " + String(c.width || DEFAULT_WIDTH));
      if (decimalsOf(c.decimals) != null) lines.push("    decimals: " + decimalsOf(c.decimals));
      if ((c.unit || "").trim()) lines.push("    unit: " + yq(c.unit.trim()));
      if (c.align && c.align !== "auto") lines.push("    align: " + yq(c.align));
      if (c.tags && c.tags.length) lines.push("    tags: " + yq(JSON.stringify(c.tags)));
      if ((c.note || "").trim()) lines.push("    note: " + yq(c.note.trim()));
      if (c.extra) Object.keys(c.extra).forEach(function (k) {
        if (/^[A-Za-z_][\w-]*$/.test(k)) lines.push("    " + k + ": " + yq(c.extra[k]));
      });
    });
    lines.push("---");
    var body = (sheet.notes || "").replace(/\s+$/, "");
    return lines.join("\n") + "\n" + (body ? "\n" + body + "\n" : "");
  }

  // ---------- storage adapter: CSV/TSV file + .md sidecar ----------
  var fileAdapter = {
    load: function (text, kind, sidecar) {
      var sheet = fromTable(parseDelimited(text, kind === "tsv" ? "\t" : ","));
      if (sidecar != null) applySidecar(sheet, parseSidecar(sidecar));
      return sheet;
    },
    save: function (sheet, kind) {
      var table = toTable(sheet);
      while (table.length > 1 && table[table.length - 1].every(function (v) { return v === ""; })) table.pop();
      return toDelimited(table, kind === "tsv" ? "\t" : ",");
    },
    sidecar: function (sheet, hadSidecar) {
      return hadSidecar || sidecarNeeded(sheet) ? buildSidecar(sheet) : null;
    }
  };

  var api = {
    TYPES: TYPES, DEFAULT_WIDTH: DEFAULT_WIDTH, DECIMALS: DECIMALS, decimalsOf: decimalsOf,
    parseDelimited: parseDelimited, toDelimited: toDelimited,
    colLetter: colLetter, colIndex: colIndex,
    fromTable: fromTable, toTable: toTable, blankSheet: blankSheet, clone: clone,
    getRaw: getRaw, setRaw: setRaw,
    insertRow: insertRow, deleteRow: deleteRow, moveRow: moveRow,
    insertCol: insertCol, deleteCol: deleteCol, moveCol: moveCol, setWidth: setWidth, adjustFormula: adjustFormula,
    parseNumber: parseNumber, parseCheck: parseCheck, commitValue: commitValue, textToPercentRaw: textToPercentRaw, formatValue: formatValue, editText: editText, isErr: isErr, errorDetail: errorDetail,
    parseFormula: parseFormula, evaluate: evaluate, displayGrid: displayGrid,
    sortRows: sortRows, isTotalsRow: isTotalsRow, filterRows: filterRows,
    pasteBlock: pasteBlock, copyBlock: copyBlock, valuesTable: valuesTable,
    parseSidecar: parseSidecar, applySidecar: applySidecar, buildSidecar: buildSidecar, sidecarNeeded: sidecarNeeded,
    fileAdapter: fileAdapter
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SHT = api;
})(typeof window !== "undefined" ? window : this);
