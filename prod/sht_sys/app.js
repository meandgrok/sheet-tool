/* SHEET (working name) · cc.sht: the page. The model lives in grid.js (window.SHT);
   the notes pane uses ROSEDOC MED's renderer (page.js, window.MED). The server's
   sheet source owns every path; this page only knows a connection id and a rel. */
(function () {
  "use strict";
  var G = window.SHT;
  var $ = function (id) { return document.getElementById(id); };
  var gridEl = $("grid"), wrap = $("gridWrap"), fx = $("fx"), fxRef = $("fxRef");
  var notesEl = $("notes"), flow = $("notesFlow"), notesBtn = $("notesToggle");
  var stateEl = $("state"), whereEl = $("where"), colType = $("colType"), filterEl = $("filter");
  var tip = $("colTip");

  var src = null;          // { c, rel, title, kind, hadNotes, notesState }
  var sheet = null;
  var values = null, display = null;
  var cur = { r: 1, c: 0 }, anchor = null;   // grid coords: r 0 = header row
  var editing = null;      // { r, c, input, orig }
  var undo = [], redo = [];
  var saveTimer = 0, saving = false, again = false;
  var filterQ = "", shown = [];
  var shelf = { c: "", rel: "" };
  var notesBefore = null;
  var GHOST_ROWS = 6;
  var ghostCols = 0;       // batch dec16: blank columns past the edge; typing in one adds the columns up to it
  function colAt(c) { return sheet && sheet.cols[c] || null; }
  function lastCol() { return sheet.cols.length - 1 + ghostCols; }

  function api(path, body) {
    var opt = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
    return fetch(path, opt).then(function (r) { return r.json(); });
  }
  function say(text, bad) { stateEl.textContent = text || ""; stateEl.className = bad ? "is-bad" : ""; }

  // ---------- shelf ----------
  function browse(c, rel) {
    var q = c == null ? "" : "?c=" + encodeURIComponent(c) + "&rel=" + encodeURIComponent(rel || "");
    return api("/api/browse" + q).then(paintShelf);
  }
  function paintShelf(res) {
    if (!res || !res.ok) return res;
    shelf = { c: res.connection.id, rel: res.connection.rel };
    var sel = $("connection");
    sel.innerHTML = "";
    res.connections.forEach(function (row) {
      var o = document.createElement("option");
      o.value = row.id; o.textContent = row.name; sel.appendChild(o);
    });
    sel.value = shelf.c;
    $("folderPath").textContent = shelf.rel ? "/" + shelf.rel : "/";
    $("folderUp").disabled = !shelf.rel;
    var list = $("list");
    list.innerHTML = "";
    res.entries.forEach(function (e) {
      var b = document.createElement("button");
      b.type = "button";
      var k = document.createElement("span"); k.className = "k"; k.textContent = e.kind === "dir" ? "DIR" : "SHT";
      b.appendChild(k); b.appendChild(document.createTextNode(e.name));
      b.title = e.file || e.name;
      b._entry = e;
      if (src && e.kind === "sheet" && src.c === shelf.c && src.rel === e.rel) b.classList.add("is-open");
      b.addEventListener("click", function () {
        if (e.kind === "dir") browse(shelf.c, e.rel);
        else openSheet(shelf.c, e.rel);
      });
      // batch dec16: drag a sheet onto a folder to move it there
      if (e.kind === "sheet") {
        b.draggable = true;
        b.addEventListener("dragstart", function (ev) { ev.dataTransfer.setData("text/x-sht-rel", e.rel); ev.dataTransfer.effectAllowed = "move"; });
      } else {
        b.addEventListener("dragover", function (ev) {
          if (ev.dataTransfer.types.indexOf("text/x-sht-rel") < 0) return;
          ev.preventDefault(); ev.dataTransfer.dropEffect = "move"; b.classList.add("is-drop");
        });
        b.addEventListener("dragleave", function () { b.classList.remove("is-drop"); });
        b.addEventListener("drop", function (ev) {
          b.classList.remove("is-drop");
          var rel = ev.dataTransfer.getData("text/x-sht-rel");
          if (!rel) return;
          ev.preventDefault();
          moveSheet(rel, e.rel);
        });
      }
      list.appendChild(b);
    });
    return res;
  }
  $("connection").addEventListener("change", function () { browse(this.value, ""); });
  $("folderUp").addEventListener("click", function () {
    var parts = shelf.rel.split("/"); parts.pop(); browse(shelf.c, parts.join("/"));
  });
  var phone = window.matchMedia ? window.matchMedia("(max-width: 640px)") : { matches: false };
  function setShelf(open) {
    $("shelf").classList.toggle("is-closed", !open);
    $("shelfToggle").setAttribute("aria-expanded", open ? "true" : "false");
  }
  $("shelfToggle").addEventListener("click", function () { setShelf($("shelf").classList.contains("is-closed")); });
  function badName(name) {
    return /[<>:"\/\\|?*\x00-\x1f]/.test(name) ? "That name has characters a file cannot use: < > : \" / \\ | ? *" : "";
  }
  function upper(why) { return why.charAt(0).toUpperCase() + why.slice(1); }
  // batch dec16: a new sheet starts zeroed out: one blank column, no names; more columns come as you type past the edge
  function zeroSheetText() {
    var blank = G.blankSheet(1, 0);
    blank.cols[0].name = "";
    return G.fileAdapter.save(blank, "csv");
  }
  $("newSheet").addEventListener("click", function () { newSheet($("newSheet")); });
  function newSheet(anchorEl) {
    var made = null;
    ask({ title: "New sheet", value: "", ok: "Make", placeholder: "Untitled sheet", anchor: anchorEl, submit: function (name) {
      if (badName(name)) return Promise.resolve(badName(name));
      return flushSave().then(function () {
        return api("/api/new", { c: shelf.c, folder: shelf.rel, name: name, text: zeroSheetText() });
      }).then(function (res) {
        if (!res || !res.ok) return upper(res && res.error || "could not make that sheet");
        made = res; return null;
      }, function () { return "The server did not answer"; });
    } }).then(function (name) {
      if (name == null || !made) return;
      take(made);
      browse(shelf.c, shelf.rel);
    });
  }

  // ---------- batch dec16: rename / move / delete a sheet, new folder (Files right-click) ----------
  function isOpen(rel) { return !!(src && src.c === shelf.c && src.rel === rel); }
  function moved(oldRel, res) {
    if (isOpen(oldRel)) {
      src.rel = res.rel; src.title = res.title;
      $("sheetName").textContent = res.title;
      document.title = res.title + " · SHEET";
    }
  }
  function renameSheet(e, anchorEl) {
    var result = null;
    ask({ title: "Rename sheet", value: e.name, ok: "Rename", placeholder: e.name, anchor: anchorEl, submit: function (name) {
      if (!name.trim() || name.trim() === e.name) return Promise.resolve(null);
      if (badName(name)) return Promise.resolve(badName(name));
      return (isOpen(e.rel) ? flushSave() : Promise.resolve()).then(function () {
        return api("/api/rename", { c: shelf.c, rel: e.rel, name: name });
      }).then(function (res) {
        if (!res || !res.ok) return upper(res && res.error || "could not rename that sheet");
        result = res; return null;
      }, function () { return "The server did not answer"; });
    } }).then(function () {
      if (!result || result.same) return;
      moved(e.rel, result);
      say("Renamed to " + result.title);
      browse(shelf.c, shelf.rel);
    });
  }
  function moveSheet(rel, folder) {
    return (isOpen(rel) ? flushSave() : Promise.resolve()).then(function () {
      return api("/api/move", { c: shelf.c, rel: rel, folder: folder });
    }).then(function (res) {
      if (!res || !res.ok) return say(res && res.error || "could not move that sheet", true);
      if (res.same) return;
      moved(rel, res);
      say("Moved to /" + folder);
      browse(shelf.c, shelf.rel);
    }, function () { say("not moved: the server did not answer", true); });
  }
  function moveSheetPick(e, anchorEl) {
    api("/api/folders?c=" + encodeURIComponent(shelf.c)).then(function (res) {
      if (!res || !res.ok) return say(res && res.error || "could not list folders", true);
      var here = e.rel.indexOf("/") >= 0 ? e.rel.slice(0, e.rel.lastIndexOf("/")) : "";
      var choices = res.folders.map(function (f) { return { value: f, label: "/" + f + (f === here ? "  (here now)" : "") }; });
      ask({ title: "Move “" + e.name + "” to", choices: choices, value: here, ok: "Move", anchor: anchorEl }).then(function (folder) {
        if (folder == null || folder === here) return;
        moveSheet(e.rel, folder);
      });
    });
  }
  function deleteSheet(e) {
    ask({ title: "Delete this sheet?", ok: "Delete", danger: true,
      text: "“" + e.name + "” (" + e.file + ", with its notes and export) moves to .sht-trash at the top of this connection. Nothing is erased; you can move it back from there." })
      .then(function (yes) {
        if (yes == null) return;
        var open = isOpen(e.rel);
        if (open) { clearTimeout(saveTimer); saveTimer = 0; }
        api("/api/delete", { c: shelf.c, rel: e.rel }).then(function (res) {
          if (!res || !res.ok) return say(res && res.error || "could not delete that sheet", true);
          if (open) closeSheet();
          say("Moved to .sht-trash");
          browse(shelf.c, shelf.rel);
        }, function () { say("not deleted: the server did not answer", true); });
      });
  }
  function newFolder(anchorEl) {
    var made = null;
    ask({ title: "New folder", value: "", ok: "Make", placeholder: "Untitled folder", anchor: anchorEl, submit: function (name) {
      if (badName(name)) return Promise.resolve(badName(name));
      return api("/api/folder", { c: shelf.c, folder: shelf.rel, name: name }).then(function (res) {
        if (!res || !res.ok) return upper(res && res.error || "could not make that folder");
        made = res; return null;
      }, function () { return "The server did not answer"; });
    } }).then(function () {
      if (!made) return;
      say("Made folder " + made.name);
      browse(shelf.c, shelf.rel);
    });
  }
  function closeSheet() {
    src = null; sheet = null; undo = []; redo = []; anchor = null;
    $("sheetName").textContent = ""; document.title = "SHEET (working name)";
    setNotesOpen(false);
    render();
  }

  // ---------- open / save ----------
  function openSheet(c, rel) {
    return flushSave().then(function () { return api("/api/sheet?c=" + encodeURIComponent(c) + "&rel=" + encodeURIComponent(rel)); })
      .then(function (res) {
        if (!res || !res.ok) return say(res && res.error || "could not open", true);
        take(res);
        if (phone.matches) setShelf(false);
        browse(shelf.c, shelf.rel);
      });
  }
  function take(res) {
    src = { c: res.c, rel: res.rel, title: res.title, kind: res.kind, hadNotes: res.notes_state === "ours", notesState: res.notes_state, rev: res.rev };
    sheet = G.fileAdapter.load(res.text, res.kind, res.notes);
    stale = false; hideStale();
    // fixes dec16: a sheet whose .md is not SHEET's keeps its column widths in SHEET's own widths store
    if (res.notes_state !== "ours" && Array.isArray(res.widths)) {
      res.widths.forEach(function (w, c) { if (sheet.cols[c] && typeof w === "number" && isFinite(w)) G.setWidth(sheet, c, w); });
    }
    widthsDirty = false;
    undo = []; redo = [];
    cur = { r: sheet.rows.length ? 1 : 0, c: 0 }; anchor = null; filterQ = ""; filterEl.value = "";
    $("sheetName").textContent = res.title;
    document.title = res.title + " · SHEET";
    paintNotes(true);
    var notesOff = src.notesState === "taken";
    notesBtn.disabled = notesOff;
    notesBtn.title = notesOff ? res.title + ".md is not a SHEET notes file, so notes are off for this sheet (nothing would be saved)" : "Notes about this sheet";
    flow.contentEditable = notesOff ? "false" : "true";
    // polish dec16: column notes and column types live in that same .md, so they are off too (nothing would be saved)
    var colWhy = notesOff ? res.title + ".md is not a SHEET notes file, so column notes and column types are off for this sheet (nothing would be saved)" : "";
    var colNoteBtn = document.querySelector('[data-act="col-note"]');
    colNoteBtn.disabled = notesOff;
    colNoteBtn.title = notesOff ? colWhy : "Column note";
    colType.disabled = notesOff;
    colType.title = notesOff ? colWhy : "Cell type for this column";
    if (notesOff) setNotesOpen(false);
    recompute(); render();
    say(src.notesState === "taken" ? "A .md by this name is not a SHEET notes file, so notes stay off" : "Opened", src.notesState === "taken");
    wrap.focus();
  }
  function scheduleSave() {
    if (!src) return;
    if (stale) return; // fixes dec16: an out-of-date copy does not try to save again
    say("Editing\u2026");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 700);
  }
  // polish dec16: MED's serializer escapes * in plain text, so a typed **bold** came back as \*\*bold\*\*.
  // Turn typed pairs into marks on a copy first (same rules as MED's renderer), then serialize the copy.
  // batch dec16: a pair only counts when its stars are not inside a word or number, so 2*3*4 stays plain
  // (the same rule the live formatting below uses). Text in code is never touched.
  var MARK_RE = /(?<![\w*\\])\*\*([^*\s](?:[^*\n]*?[^*\s])?)\*\*(?![\w*])|(?<![\w*\\])\*([^*\s](?:[^*\n]*?[^*\s])?)\*(?![\w*])/g;
  function notesMarkdown() {
    var copy = flow.cloneNode(true);
    copy.normalize(); // MED paints each escape as its own text node; join them so a pair can match
    var walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT, null);
    var texts = [];
    while (walker.nextNode()) if (!walker.currentNode.parentNode.closest("code, pre")) texts.push(walker.currentNode);
    texts.forEach(function (node) {
      var s = node.textContent, last = 0, m, frag = null;
      MARK_RE.lastIndex = 0;
      while ((m = MARK_RE.exec(s))) {
        frag = frag || document.createDocumentFragment();
        if (m.index > last) frag.appendChild(document.createTextNode(s.slice(last, m.index)));
        var mk = document.createElement(m[1] != null ? "strong" : "em");
        mk.textContent = m[1] != null ? m[1] : m[2];
        frag.appendChild(mk);
        last = m.index + m[0].length;
      }
      if (!frag) return;
      if (last < s.length) frag.appendChild(document.createTextNode(s.slice(last)));
      node.parentNode.replaceChild(frag, node);
    });
    return MED.serialize(copy).replace(/\s+$/, "");
  }
  function readNotes() {
    if (sheet && flow.dataset.dirty === "1") sheet.notes = notesMarkdown();
  }
  function save() {
    clearTimeout(saveTimer); saveTimer = 0;
    if (!src || !sheet) return Promise.resolve();
    if (stale) return Promise.resolve();
    if (saving) { again = true; return Promise.resolve(); }
    readNotes();
    saving = true;
    var text = G.fileAdapter.save(sheet, src.kind);
    var notes = src.notesState === "taken" ? null : G.fileAdapter.sidecar(sheet, src.hadNotes);
    var body = { c: src.c, rel: src.rel, text: text, notes: notes, rev: src.rev };
    // widths go to the side store only once a width was changed here, so just opening a sheet writes nothing
    if (src.notesState !== "ours") body.widths = sheet.cols.map(function (col) { return col.width; });
    var sentWidths = !!body.widths;
    say("Saving\u2026");
    return api("/api/save", body).then(function (res) {
      saving = false;
      if (res && res.stale) { markStale(); return; }
      if (!res || !res.ok) return say(res && res.error || "not saved", true);
      if (res.rev) src.rev = res.rev;
      if (sentWidths) widthsDirty = false;
      if (res.notes_state === "ours") src.hadNotes = true;
      src.notesState = res.notes_state;
      say("Saved");
      if (again) { again = false; return save(); }
    }, function () { saving = false; say("not saved: the server did not answer", true); });
  }
  function flushSave() { return saveTimer ? save() : Promise.resolve(); }

  // ---------- fixes dec16: the same sheet open twice ----------
  // The server refuses a save from a copy that is out of date (409). This copy then stops saving and shows a
  // notice with Reload; nothing on disk is overwritten.
  var stale = false, widthsDirty = false;
  var staleEl = document.createElement("div");
  staleEl.className = "sht-stale"; staleEl.id = "staleNotice"; staleEl.hidden = true; staleEl.setAttribute("role", "alert");
  var staleMsg = document.createElement("span");
  staleMsg.textContent = "This sheet changed elsewhere (in another tab or window). Your changes here are not saved.";
  var staleBtn = document.createElement("button");
  staleBtn.type = "button"; staleBtn.id = "staleReload"; staleBtn.textContent = "Reload";
  staleEl.appendChild(staleMsg); staleEl.appendChild(staleBtn);
  $("notes").parentNode.insertBefore(staleEl, $("notes"));
  staleBtn.addEventListener("click", function () {
    if (!src) return;
    var c = src.c, rel = src.rel;
    clearTimeout(saveTimer); saveTimer = 0;
    api("/api/sheet?c=" + encodeURIComponent(c) + "&rel=" + encodeURIComponent(rel)).then(function (res) {
      if (!res || !res.ok) return say(res && res.error || "could not reload", true);
      take(res);
    });
  });
  function hideStale() { if (staleEl) staleEl.hidden = true; }
  function markStale() {
    stale = true; again = false;
    clearTimeout(saveTimer); saveTimer = 0;
    staleEl.hidden = false;
    say("Not saved: this sheet changed elsewhere", true);
  }

  // ---------- model changes (undoable) ----------
  function snap() { readNotes(); return { sheet: G.clone(sheet), cur: { r: cur.r, c: cur.c } }; }
  function change(fn) {
    if (!sheet) return;
    undo.push(snap()); if (undo.length > 200) undo.shift();
    redo = [];
    fn();
    recompute(); render(); scheduleSave();
  }
  function restore(from, to) {
    if (!sheet || !from.length) return;
    to.push(snap());
    var s = from.pop();
    sheet = s.sheet; cur = s.cur; anchor = null;
    paintNotes(false);
    recompute(); render(); scheduleSave();
  }
  function recompute() {
    values = G.evaluate(sheet);
    display = G.displayGrid(sheet, values);
    shown = G.filterRows(sheet, filterQ, display);
  }

  // ---------- notes pane ----------
  function paintNotes(fresh) {
    MED.render(flow, sheet.notes || "");
    flow.dataset.dirty = "";
    if (fresh) setNotesOpen(!!(sheet.notes || "").trim());
  }
  function setNotesOpen(open) {
    notesEl.hidden = !open;
    notesBtn.setAttribute("aria-pressed", open ? "true" : "false");
  }
  notesBtn.addEventListener("click", function () {
    if (!sheet || (src && src.notesState === "taken")) return;
    setNotesOpen(notesEl.hidden);
    if (!notesEl.hidden) flow.focus();
  });
  try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch (e) {}
  flow.addEventListener("focus", function () { notesBefore = sheet ? sheet.notes : null; });
  flow.addEventListener("input", function (e) {
    flow.dataset.dirty = "1";
    // fixes dec16: a mark that closed at the end of a line leaves the caret right after the mark; Chrome then
    // types the next character inside it (and turns a space typed there into a non-breaking space).
    // beforeinput noted that spot, so the typed character is moved back out after the mark.
    var spot = pendingOutside; pendingOutside = null;
    if (!spot) liveMarks(e);
    scheduleSave();
    if (spot && spot.parentNode) keepOutside(spot, e);
    plainSpaces();
  });
  var pendingOutside = null;
  flow.addEventListener("beforeinput", function () {
    pendingOutside = null;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed || !sel.anchorNode || sel.anchorNode.nodeType !== 1 || !flow.contains(sel.anchorNode)) return;
    var before = sel.anchorNode.childNodes[sel.anchorOffset - 1];
    if (before && before.nodeType === 1 && /^(STRONG|EM)$/.test(before.nodeName)) { pendingOutside = before; before.dataset.len = String(before.textContent.length); }
  });
  flow.addEventListener("keydown", function (e) {
    if (e.key === "ArrowLeft" && !e.shiftKey && !e.isComposing) {
      var s0 = window.getSelection();
      if (s0 && s0.rangeCount && s0.isCollapsed && s0.anchorNode && flow.contains(s0.anchorNode)) {
        var cn = s0.anchorNode, prevEl = null;
        if (cn.nodeType === 1) prevEl = cn.childNodes[s0.anchorOffset - 1];
        else if (cn.nodeType === 3 && s0.anchorOffset === 0) prevEl = cn.previousSibling;
        // fixes dec16: caret right after a mark that ends the line sits in the paragraph; Left goes to the end inside the mark
        if (prevEl && prevEl.nodeType === 1 && /^(STRONG|EM)$/.test(prevEl.nodeName) && !prevEl.nextSibling) {
          var lastT = prevEl.lastChild;
          if (lastT && lastT.nodeType === 3) { e.preventDefault(); caretAt(lastT, lastT.textContent.length); return; }
        }
      }
    }
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    var sel = window.getSelection();
    // fixes dec16c: Enter with the caret inside a bold/italic that ends the line (e.g. after Backspace there)
    // starts a plain new line; text after the caret moves down as plain text, and italic does not carry on.
    if (sel && sel.rangeCount && sel.isCollapsed && sel.anchorNode && sel.anchorNode.nodeType === 3 && flow.contains(sel.anchorNode)) {
      var mk = sel.anchorNode.parentNode;
      if (mk && /^(STRONG|EM)$/.test(mk.nodeName)) {
        var tailR = document.createRange(); tailR.setStart(sel.anchorNode, sel.anchorOffset); tailR.setEndAfter(mk);
        var blk = mk; while (blk.parentNode && blk.parentNode !== flow) blk = blk.parentNode;
        var restR = document.createRange(); restR.setStartAfter(mk); restR.setEndAfter(blk.lastChild || blk);
        var blank = function (r) { return !r.toString().replace(/[\s\u00a0]/g, "") && !r.cloneContents().querySelector("img"); };
        if (blk !== mk && blank(restR) && !mk.nextSibling) {
          e.preventDefault();
          var tail = tailR.extractContents();
          var holder = document.createElement("span"); holder.appendChild(tail);
          var plainTail = Array.prototype.slice.call(holder.childNodes);
          // unwrap anything the mark left around the tail
          var flat = [];
          plainTail.forEach(function (n) {
            if (n.nodeType === 1 && /^(STRONG|EM)$/.test(n.nodeName)) { while (n.firstChild) flat.push(n.removeChild(n.firstChild)); }
            else flat.push(n);
          });
          if (!mk.textContent && !mk.querySelector("img, br")) mk.parentNode.removeChild(mk);
          var nl;
          if (blk.nodeName === "LI") nl = MED.makeLi(); else nl = MED.make("p");
          flat.forEach(function (n) { if (n.nodeType !== 1 || n.nodeName !== "BR") nl.appendChild(n); });
          if (!nl.textContent) { while (nl.firstChild) nl.removeChild(nl.firstChild); nl.appendChild(document.createElement("br")); }
          blk.parentNode.insertBefore(nl, blk.nextSibling);
          var firstT = nl.firstChild;
          if (firstT && firstT.nodeType === 3) caretAt(firstT, 0); else caretAt(nl, 0);
          flow.dataset.dirty = "1"; scheduleSave();
          return;
        }
      }
    }
    if (!sel || !sel.rangeCount || !sel.isCollapsed || !sel.anchorNode || sel.anchorNode.nodeType !== 1) return;
    var pn = sel.anchorNode, before = pn.childNodes[sel.anchorOffset - 1];
    if (!before || before.nodeType !== 1 || !/^(STRONG|EM)$/.test(before.nodeName) || !flow.contains(pn)) return;
    // fixes dec16: Enter right after a mark that ends the line starts a plain new line (not a bold/italic one)
    e.preventDefault();
    var block = pn; while (block.parentNode && block.parentNode !== flow) block = block.parentNode;
    if (block.nodeName === "LI") {
      if (!block.textContent) return;
      var li = MED.makeLi(); li.appendChild(document.createElement("br"));
      block.parentNode.insertBefore(li, block.nextSibling); caretAt(li, 0);
    } else {
      var np = MED.make("p"); np.appendChild(document.createElement("br"));
      block.parentNode.insertBefore(np, block.nextSibling); caretAt(np, 0);
    }
    flow.dataset.dirty = "1"; scheduleSave();
  });
  function keepOutside(mk, e) {
    var type = (e && e.inputType) || "";
    var had = mk.dataset.len; delete mk.dataset.len;
    if (type && type.indexOf("insert") !== 0) return;
    if (type === "insertParagraph" || type === "insertLineBreak") return;
    var inner = mk.lastChild;
    if (!inner || inner.nodeType !== 3 || had == null) return;
    var t = inner.textContent, n = t.length - Number(had);
    if (!(n > 0) || n > 2) return;
    var moved = t.slice(t.length - n); // a trailing space stays a non-breaking space, as Chrome keeps it anywhere
    inner.textContent = t.slice(0, t.length - n);
    var nx = mk.nextSibling;
    if (nx && nx.nodeType === 3) nx.insertData(0, moved);
    else { nx = document.createTextNode(moved); mk.parentNode.insertBefore(nx, mk.nextSibling); }
    caretAt(nx, moved.length);
    plainSpaces();
  }
  // fixes dec16: a non-breaking space straight after a live mark becomes a plain space once something follows it
  function plainSpaces() {
    var sel = window.getSelection(), n0 = sel && sel.rangeCount ? sel.anchorNode : null, o0 = sel && sel.rangeCount ? sel.anchorOffset : 0;
    var w = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT, null), changed = false;
    while (w.nextNode()) {
      var t = w.currentNode, prev = t.previousSibling;
      if (prev && prev.nodeType === 1 && /^(STRONG|EM)$/.test(prev.nodeName) && t.textContent.charAt(0) === " " && t.textContent.length > 1) {
        t.replaceData(0, 1, " "); changed = true;
      }
    }
    if (changed && n0 && n0.isConnected) caretAt(n0, Math.min(o0, n0.nodeType === 3 ? n0.textContent.length : n0.childNodes.length));
  }

  // ---------- batch dec16: notes format while you type ----------
  // "# " .. "###### " at the start of a paragraph makes a heading, "- " or "* " a bullet;
  // **bold** and *italic* turn into marks when you type the next character after the closing star(s).
  var STRONG_END = /(?<![\w*\\])\*\*([^*\s](?:[^*\n]*?[^*\s])?)\*\*$/;
  var EM_END = /(?<![\w*\\])\*([^*\s](?:[^*\n]*?[^*\s])?)\*$/;
  function liveMarks(e) {
    if (e && (e.isComposing || (e.inputType && e.inputType.indexOf("insert") !== 0))) return;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    var node = sel.anchorNode, off = sel.anchorOffset;
    if (!node || node.nodeType !== 3 || !flow.contains(node) || node.parentNode.closest("code, pre")) return;
    if (!liveBlock(node, off)) liveInline(node, off);
  }
  function caretAt(node, off) {
    var r = document.createRange(); r.setStart(node, off); r.collapse(true);
    var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
  }
  function liveBlock(node, off) {
    var block = node.parentNode;
    while (block && block.parentNode !== flow) block = block.parentNode;
    if (!block || block.nodeName !== "P") return false;
    var text = block.textContent;
    var h = /^(#{1,6})[ \u00a0]/.exec(text), li = /^[-*][ \u00a0]/.exec(text);
    var m = h || li;
    if (!m) return false;
    var r = document.createRange(); r.setStart(block, 0); r.setEnd(node, off);
    if (r.toString().length !== m[0].length) return false; // only right after the space is typed
    var target, out;
    if (h) { target = out = MED.make("h", h[1].length); }
    else {
      target = MED.makeLi();
      var prev = block.previousElementSibling;
      out = prev && prev.nodeName === "UL" ? null : MED.make("ul");
      (out || prev).appendChild(target);
    }
    while (block.firstChild) target.appendChild(block.firstChild);
    var cut = m[0].length, w = document.createTreeWalker(target, NodeFilter.SHOW_TEXT, null), first = null;
    while (cut > 0 && w.nextNode()) {
      var t = w.currentNode, n = Math.min(cut, t.textContent.length);
      t.textContent = t.textContent.slice(n); cut -= n;
      if (!first) first = t;
    }
    if (!target.textContent) { while (target.firstChild) target.removeChild(target.firstChild); target.appendChild(document.createElement("br")); }
    if (out) block.parentNode.replaceChild(out, block); else block.parentNode.removeChild(block);
    if (first && target.contains(first) && first.textContent) caretAt(first, 0); else caretAt(target, 0);
    return true;
  }
  function liveInline(node, off) {
    var s = node.textContent, head = s.slice(0, off);
    // fixes dec16: the mark forms as soon as its closing star is typed, also at the end of a line;
    // a character typed after the closing star still formats it, as before.
    var m = STRONG_END.exec(head), tag = "strong", cut = off;
    if (!m) { m = EM_END.exec(head); tag = "em"; }
    if (!m) {
      var last = head.charAt(head.length - 1);
      if (!last || /[\w*]/.test(last)) return;
      var body = head.slice(0, -1); cut = off - 1;
      m = STRONG_END.exec(body); tag = "strong";
      if (!m) { m = EM_END.exec(body); tag = "em"; }
      if (!m) return;
    }
    var mk = document.createElement(tag); mk.textContent = m[1];
    // fixes dec16: Chrome stores a space typed straight after a mark as a non-breaking space; keep a plain space
    var rest = s.slice(cut);
    if (cut < off) rest = rest.replace(/^\u00a0/, " ");
    var parent = node.parentNode;
    if (m.index) parent.insertBefore(document.createTextNode(s.slice(0, m.index)), node);
    parent.insertBefore(mk, node);
    var after = null;
    if (rest) { after = document.createTextNode(rest); parent.insertBefore(after, node); }
    parent.removeChild(node);
    if (after) caretAt(after, off - cut);
    else caretAt(parent, Array.prototype.indexOf.call(parent.childNodes, mk) + 1);
    plainSpaces();
  }
  flow.addEventListener("blur", function () {
    if (!sheet || notesBefore == null) return;
    if (flow.dataset.dirty !== "1") { notesBefore = null; return; }
    var now = notesMarkdown();
    if (now !== notesBefore) {
      var before = G.clone(sheet); before.notes = notesBefore;
      undo.push({ sheet: before, cur: { r: cur.r, c: cur.c } }); redo = [];
      sheet.notes = now;
    }
    notesBefore = null;
  });

  // ---------- render ----------
  function isNum(v) { return typeof v === "number"; }
  function isErr(v) { return v && typeof v === "object" && v.error; }
  function visibleRows() {
    var rows = shown.map(function (i) { return i + 1; });
    if (!filterQ) for (var g = 0; g < GHOST_ROWS; g++) rows.push(sheet.rows.length + 1 + g);
    return rows;
  }
  function inBlock(r, c) {
    if (!anchor) return false;
    return r >= Math.min(anchor.r, cur.r) && r <= Math.max(anchor.r, cur.r) && c >= Math.min(anchor.c, cur.c) && c <= Math.max(anchor.c, cur.c);
  }
  function paintControls() {
    var none = !sheet, metaOff = colMetaOff();
    document.querySelectorAll(".bar button, .bar select, .bar input").forEach(function (el) { el.disabled = none; });
    fx.disabled = none;
    if (none) { fx.value = ""; fxRef.textContent = ""; whereEl.textContent = ""; return; }
    document.querySelector('[data-act="col-note"]').disabled = metaOff || !colAt(cur.c);
    colType.disabled = metaOff || !colAt(cur.c);
    notesBtn.disabled = metaOff;
  }
  function render() {
    $("empty").hidden = !!sheet;
    gridEl.innerHTML = "";
    paintControls();
    if (!sheet) return;
    var cg = document.createElement("colgroup");
    var g0 = document.createElement("col"); g0.style.width = "44px"; cg.appendChild(g0);
    sheet.cols.forEach(function (col) { var x = document.createElement("col"); x.style.width = col.width + "px"; cg.appendChild(x); });
    gridEl.appendChild(cg);
    var total = 44; sheet.cols.forEach(function (col) { total += col.width; });
    ghostCols = Math.min(26, Math.max(2, Math.ceil((wrap.clientWidth - total) / G.DEFAULT_WIDTH)));
    for (var gc = 0; gc < ghostCols; gc++) { var gx = document.createElement("col"); gx.style.width = G.DEFAULT_WIDTH + "px"; cg.appendChild(gx); }
    total += ghostCols * G.DEFAULT_WIDTH;
    gridEl.style.width = total + "px";
    var NC = sheet.cols.length;
    var thead = document.createElement("thead");
    var letters = document.createElement("tr"); letters.className = "letters";
    var corner = document.createElement("th"); corner.className = "gut"; letters.appendChild(corner);
    sheet.cols.forEach(function (col, c) {
      var th = document.createElement("th");
      th.dataset.c = c; th.dataset.kind = "letter";
      th.textContent = G.colLetter(c);
      if (c === cur.c) th.className = "col-on";
      if ((col.note || "").trim()) th.classList.add("has-note");
      var nb = document.createElement("button");
      nb.type = "button"; nb.className = "note-btn"; nb.dataset.c = c; nb.textContent = "\u270e"; nb.title = "Column note";
      if (colMetaOff()) { nb.disabled = true; nb.title = colType.title; }
      th.appendChild(nb);
      var grip = document.createElement("span"); grip.className = "col-grip"; grip.dataset.c = c; th.appendChild(grip);
      letters.appendChild(th);
    });
    for (var lc = NC; lc < NC + ghostCols; lc++) {
      var gth = document.createElement("th"); gth.className = "ghost-col" + (lc === cur.c ? " col-on" : ""); gth.textContent = G.colLetter(lc);
      letters.appendChild(gth);
    }
    thead.appendChild(letters);
    var names = document.createElement("tr"); names.className = "names";
    var g1 = document.createElement("th"); g1.className = "gut"; g1.textContent = "1"; names.appendChild(g1);
    sheet.cols.forEach(function (col, c) {
      var th = document.createElement("th");
      th.dataset.r = 0; th.dataset.c = c;
      th.textContent = col.name;
      if ((col.note || "").trim()) th.classList.add("has-note");
      mark(th, 0, c);
      names.appendChild(th);
    });
    for (var nc = NC; nc < NC + ghostCols; nc++) {
      var gn = document.createElement("th"); gn.className = "ghost"; gn.dataset.r = 0; gn.dataset.c = nc;
      mark(gn, 0, nc); names.appendChild(gn);
    }
    thead.appendChild(names);
    gridEl.appendChild(thead);
    var tbody = document.createElement("tbody");
    visibleRows().forEach(function (r) {
      var tr = document.createElement("tr");
      var gut = document.createElement("th"); gut.className = "gut"; gut.textContent = String(r + 1); gut.dataset.row = r;
      tr.appendChild(gut);
      var ghost = r > sheet.rows.length;
      for (var c = 0; c < sheet.cols.length; c++) {
        var td = document.createElement("td");
        td.dataset.r = r; td.dataset.c = c;
        if (ghost) td.className = "ghost";
        else {
          var v = values[r][c];
          td.textContent = display[r][c];
          if (isNum(v)) td.classList.add("num");
          if (isErr(v)) td.classList.add("err");
        }
        mark(td, r, c);
        tr.appendChild(td);
      }
      for (var xc = NC; xc < NC + ghostCols; xc++) {
        var gtd = document.createElement("td"); gtd.className = "ghost"; gtd.dataset.r = r; gtd.dataset.c = xc;
        mark(gtd, r, xc); tr.appendChild(gtd);
      }
      tbody.appendChild(tr);
    });
    gridEl.appendChild(tbody);
    paintCurrent();
  }
  function mark(cell, r, c) {
    if (inBlock(r, c)) cell.classList.add("sel");
    if (r === cur.r && c === cur.c) cell.classList.add("cur");
  }
  function cellEl(r, c) { return gridEl.querySelector('[data-r="' + r + '"][data-c="' + c + '"]'); }
  function paintCurrent() {
    if (!sheet) return;
    fxRef.textContent = G.colLetter(cur.c) + (cur.r + 1);
    var col = colAt(cur.c);
    if (document.activeElement !== fx) fx.value = G.editText(G.getRaw(sheet, cur.r, cur.c), cur.r === 0 || !col ? "text" : col.type);
    colType.value = col ? col.type : "text";
    colType.disabled = colMetaOff() || !col;
    document.querySelector('[data-act="col-note"]').disabled = colMetaOff() || !col;
    whereEl.textContent = sheet.rows.length + " rows \u00b7 " + sheet.cols.length + " columns" + (filterQ ? " \u00b7 showing " + shown.length : "");
  }
  function moveTo(r, c, extend, stay) {
    if (!sheet) return;
    var rows = [0].concat(visibleRows());
    c = Math.max(0, Math.min(lastCol(), c));
    if (rows.indexOf(r) < 0) r = rows[rows.length - 1];
    if (extend) { if (!anchor) anchor = { r: cur.r, c: cur.c }; } else anchor = null;
    cur = { r: r, c: c };
    render();
    var el = cellEl(r, c);
    if (el && el.scrollIntoView && !stay) el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  function step(dr, dc, extend) {
    var rows = [0].concat(visibleRows());
    var i = rows.indexOf(cur.r);
    var ni = Math.max(0, Math.min(rows.length - 1, i + dr));
    moveTo(rows[ni], cur.c + dc, extend);
  }

  // ---------- editing ----------
  function startEdit(seed) {
    if (!sheet || editing) return;
    var el = cellEl(cur.r, cur.c);
    if (!el) return;
    var type = cur.r === 0 || !colAt(cur.c) ? "text" : colAt(cur.c).type;
    var orig = G.editText(G.getRaw(sheet, cur.r, cur.c), type);
    var input = document.createElement("input");
    input.type = "text"; input.spellcheck = false;
    input.value = seed != null ? seed : orig;
    el.textContent = ""; el.classList.add("editing"); el.appendChild(input);
    editing = { r: cur.r, c: cur.c, input: input, orig: orig };
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    input.addEventListener("keydown", editKeys);
    input.addEventListener("blur", function () { if (editing && editing.input === input) commit(0, 0); });
  }
  function commitValue(r, c, text) {
    if (c >= sheet.cols.length) { // typed past the edge: add the columns up to this one (blank names)
      if (!String(text).trim()) return false;
      change(function () {
        while (sheet.cols.length <= c) G.insertCol(sheet, sheet.cols.length);
        G.setRaw(sheet, r, c, r === 0 ? text : G.commitValue("text", text));
      });
      return true;
    }
    var stored = r === 0 ? text : G.commitValue(sheet.cols[c].type, text);
    if (stored === G.getRaw(sheet, r, c)) return false;
    change(function () { G.setRaw(sheet, r, c, stored); });
    return true;
  }
  function commit(dr, dc) {
    if (!editing) return;
    var e = editing; editing = null;
    if (!commitValue(e.r, e.c, e.input.value)) render();
    if (dr || dc) step(dr, dc, false);
    wrap.focus();
  }
  function cancel() { editing = null; render(); wrap.focus(); }
  function editKeys(e) {
    if (e.key === "Enter") { e.preventDefault(); commit(e.shiftKey ? -1 : 1, 0); }
    else if (e.key === "Tab") { e.preventDefault(); commit(0, e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape") { e.preventDefault(); cancel(); }
  }
  fx.addEventListener("keydown", function (e) {
    if (!sheet) return;
    if (e.key === "Enter") { e.preventDefault(); commitValue(cur.r, cur.c, fx.value); fx.blur(); step(1, 0, false); wrap.focus(); }
    else if (e.key === "Escape") { e.preventDefault(); fx.blur(); paintCurrent(); wrap.focus(); }
  });

  function clearBlock() {
    var a = anchor || cur;
    change(function () {
      for (var r = Math.min(a.r, cur.r); r <= Math.max(a.r, cur.r); r++)
        for (var c = Math.min(a.c, cur.c); c <= Math.max(a.c, cur.c); c++)
          if (c < sheet.cols.length && (r === 0 || r <= sheet.rows.length)) G.setRaw(sheet, r, c, "");
    });
  }

  wrap.addEventListener("keydown", function (e) {
    if (!sheet || editing || e.target !== wrap) return;
    var mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); if (e.shiftKey) restore(redo, undo); else restore(undo, redo); return; }
    if (mod && (e.key === "y" || e.key === "Y")) { e.preventDefault(); restore(redo, undo); return; }
    if (mod && (e.key === "s" || e.key === "S")) { e.preventDefault(); save(); return; }
    if (mod) return;
    switch (e.key) {
      case "ArrowUp": e.preventDefault(); return step(-1, 0, e.shiftKey);
      case "ArrowDown": e.preventDefault(); return step(1, 0, e.shiftKey);
      case "ArrowLeft": e.preventDefault(); return step(0, -1, e.shiftKey);
      case "ArrowRight": e.preventDefault(); return step(0, 1, e.shiftKey);
      case "Tab": e.preventDefault(); return step(0, e.shiftKey ? -1 : 1, false);
      case "Enter": case "F2": e.preventDefault(); return startEdit(null);
      case "Delete": case "Backspace": e.preventDefault(); return clearBlock();
    }
    if (e.key.length === 1 && !e.altKey) { e.preventDefault(); startEdit(e.key); }
  });
  document.addEventListener("keydown", function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "s" || e.key === "S")) { e.preventDefault(); save(); }
  });

  // ---------- mouse ----------
  var dragSel = false;
  gridEl.addEventListener("mousedown", function (e) {
    if (!sheet || e.button === 2) return;
    var t = e.target;
    if (t.classList.contains("col-grip")) return startResize(e, +t.dataset.c);
    if (t.classList.contains("note-btn")) { e.preventDefault(); return editColNote(+t.dataset.c); }
    if (editing && t.closest("input")) return;
    var cell = t.closest("[data-r]");
    if (cell) {
      e.preventDefault();
      if (editing) commit(0, 0);
      moveTo(+cell.dataset.r, +cell.dataset.c, e.shiftKey);
      dragSel = true; if (!anchor) anchor = { r: cur.r, c: cur.c };
      wrap.focus();
      return;
    }
    var letter = t.closest('[data-kind="letter"]');
    if (letter) { e.preventDefault(); moveTo(cur.r, +letter.dataset.c, false); wrap.focus(); return; }
    var gut = t.closest("[data-row]");
    if (gut) { e.preventDefault(); moveTo(+gut.dataset.row, cur.c, false); wrap.focus(); }
  });
  gridEl.addEventListener("mousemove", function (e) {
    if (!dragSel || !(e.buttons & 1)) return;
    var cell = e.target.closest("[data-r]");
    if (cell && (+cell.dataset.r !== cur.r || +cell.dataset.c !== cur.c)) {
      var a = anchor; cur = { r: +cell.dataset.r, c: +cell.dataset.c }; anchor = a; render();
    }
  });
  document.addEventListener("mouseup", function () {
    if (dragSel && anchor && anchor.r === cur.r && anchor.c === cur.c) anchor = null;
    dragSel = false;
  });
  gridEl.addEventListener("dblclick", function (e) {
    var cell = e.target.closest("[data-r]");
    if (cell && sheet) { moveTo(+cell.dataset.r, +cell.dataset.c, false); startEdit(null); }
  });

  function startResize(e, c) {
    e.preventDefault(); e.stopPropagation();
    var before = snap();
    var x0 = e.clientX, w0 = sheet.cols[c].width;
    var grip = e.target; grip.classList.add("is-drag");
    function mv(ev) {
      G.setWidth(sheet, c, w0 + ev.clientX - x0);
      var colEl = gridEl.querySelectorAll("col")[c + 1];
      if (colEl) colEl.style.width = sheet.cols[c].width + "px";
      var total = 44; sheet.cols.forEach(function (col) { total += col.width; });
      gridEl.style.width = total + "px";
    }
    function up() {
      document.removeEventListener("mousemove", mv); document.removeEventListener("mouseup", up);
      grip.classList.remove("is-drag");
      if (sheet.cols[c].width !== w0) { undo.push(before); redo = []; widthsDirty = true; scheduleSave(); }
      render();
    }
    document.addEventListener("mousemove", mv); document.addEventListener("mouseup", up);
  }

  // column note: shows on hover over the column's header
  gridEl.addEventListener("mouseover", function (e) {
    var th = e.target.closest && e.target.closest("thead th[data-c]");
    if (!th || !sheet) { tip.hidden = true; return; }
    var note = (sheet.cols[+th.dataset.c] || {}).note || "";
    if (!note.trim()) { tip.hidden = true; return; }
    var box = th.getBoundingClientRect(), head = gridEl.tHead.getBoundingClientRect();
    tip.textContent = note;
    tip.hidden = false;
    tip.style.left = Math.max(4, Math.min(window.innerWidth - tip.offsetWidth - 4, box.left)) + "px";
    // batch dec16: below both header rows (letters and names) so it never covers a column name;
    // above them when there is no room below
    var top = head.bottom + 4;
    if (top + tip.offsetHeight > window.innerHeight - 4) top = Math.max(4, head.top - tip.offsetHeight - 4);
    tip.style.top = top + "px";
  });
  gridEl.addEventListener("mouseleave", function () { tip.hidden = true; });

  function colMetaOff() { return !!(src && src.notesState === "taken"); }
  function editColNote(c) {
    if (!sheet || colMetaOff() || !colAt(c)) return;
    var col = sheet.cols[c];
    ask({ title: "Note for column " + G.colLetter(c) + (col.name ? " \u00b7 " + col.name : ""), value: col.note || "", multi: true, ok: "Save" })
      .then(function (text) {
        if (text == null) return;
        var v = text.replace(/\s+$/, "");
        if (v === (col.note || "")) return;
        change(function () { sheet.cols[c].note = v; });
      });
  }

  // ---------- toolbar ----------
  var COL_ACTS = ["col-del", "col-left", "col-right", "col-note", "sort-asc", "sort-desc"];
  function act(name) {
    if (!sheet && name !== "undo" && name !== "redo") return;
    var dr = cur.r >= 1 ? cur.r - 1 : -1;
    if (!colAt(cur.c)) { // a ghost column: only + Col (adds one at the end) and the row actions
      if (COL_ACTS.indexOf(name) >= 0) return;
      if (name === "col-add") return change(function () { G.insertCol(sheet, sheet.cols.length); cur.c = sheet.cols.length - 1; });
    }
    switch (name) {
      case "row-add": return change(function () { G.insertRow(sheet, dr + 1); cur.r = dr + 2; });
      case "row-del": if (dr < 0 || dr >= sheet.rows.length) return; return change(function () { G.deleteRow(sheet, dr); });
      case "row-up": if (dr < 1 || dr >= sheet.rows.length) return; return change(function () { G.moveRow(sheet, dr, dr - 1); cur.r -= 1; });
      case "row-down": if (dr < 0 || dr >= sheet.rows.length - 1) return; return change(function () { G.moveRow(sheet, dr, dr + 1); cur.r += 1; });
      case "col-add": return change(function () { G.insertCol(sheet, cur.c + 1); cur.c += 1; });
      case "col-del": if (sheet.cols.length < 2) return; return change(function () { G.deleteCol(sheet, cur.c); cur.c = Math.min(cur.c, sheet.cols.length - 1); });
      case "col-left": if (cur.c < 1) return; return change(function () { G.moveCol(sheet, cur.c, cur.c - 1); cur.c -= 1; });
      case "col-right": if (cur.c >= sheet.cols.length - 1) return; return change(function () { G.moveCol(sheet, cur.c, cur.c + 1); cur.c += 1; });
      case "col-note": return editColNote(cur.c);
      case "sort-asc": return change(function () { G.sortRows(sheet, cur.c, "asc"); });
      case "sort-desc": return change(function () { G.sortRows(sheet, cur.c, "desc"); });
      case "undo": return restore(undo, redo);
      case "redo": return restore(redo, undo);
      case "export":
        var text = G.toDelimited(G.valuesTable(sheet), ",");
        return flushSave().then(function () { return api("/api/export", { c: src.c, rel: src.rel, text: text }); }).then(function (res) {
          if (!res || !res.ok) return say(res && res.error || "not exported", true);
          say("Exported " + res.file);
          browse(shelf.c, shelf.rel);
        });
    }
  }
  document.querySelectorAll("[data-act]").forEach(function (b) {
    b.addEventListener("click", function () { act(b.dataset.act); if (b.dataset.act !== "col-note") wrap.focus(); });
  });
  colType.addEventListener("change", function () {
    var v = colType.value, c = cur.c;
    if (colMetaOff() || !colAt(c)) return;
    if (sheet && sheet.cols[c].type !== v) change(function () { sheet.cols[c].type = v; });
    wrap.focus();
  });
  filterEl.addEventListener("input", function () {
    filterQ = filterEl.value;
    if (!sheet) return;
    recompute(); render();
  });

  // ---------- clipboard: TSV in from Google Sheets, a block out ----------
  function gridHasFocus() { return document.activeElement === wrap && !editing; }
  document.addEventListener("copy", function (e) {
    if (!sheet || !gridHasFocus()) return;
    var a = anchor || cur;
    e.clipboardData.setData("text/plain", G.copyBlock(sheet, a.r, a.c, cur.r, cur.c, display));
    e.preventDefault();
    say("Copied");
  });
  document.addEventListener("cut", function (e) {
    if (!sheet || !gridHasFocus()) return;
    var a = anchor || cur;
    e.clipboardData.setData("text/plain", G.copyBlock(sheet, a.r, a.c, cur.r, cur.c, display));
    e.preventDefault();
    clearBlock();
  });
  document.addEventListener("paste", function (e) {
    if (!sheet || !gridHasFocus()) return;
    var text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    pasteText(text);
  });
  function pasteText(text) {
    var r0 = Math.min(cur.r, anchor ? anchor.r : cur.r), c0 = Math.min(cur.c, anchor ? anchor.c : cur.c);
    var box = null;
    change(function () { box = G.pasteBlock(sheet, r0, c0, text); });
    anchor = { r: box.r0, c: box.c0 }; cur = { r: box.r1, c: box.c1 };
    render();
    say("Pasted " + (box.r1 - box.r0 + 1) + " \u00d7 " + (box.c1 - box.c0 + 1));
  }

  // ---------- right-click / long-press app menu (polish dec16) ----------
  // Cells, the header row, column letters, row numbers, the Files list, the notes and the formula bar.
  // Each menu carries only what that spot can already do. Esc, a click outside, scroll or resize closes it;
  // arrows move; it stays on screen. Shift + right-click keeps the browser's own menu.
  var ctxEl = null, ctxBack = null, lpTimer = 0, lpPoint = null, lpFired = false;
  var ACT_LABEL = {
    "row-add": "+ Row", "row-del": "\u2212 Row", "row-up": "Row \u2191", "row-down": "Row \u2193",
    "col-add": "+ Col", "col-del": "\u2212 Col", "col-left": "Col \u2190", "col-right": "Col \u2192",
    "col-note": "Column note\u2026", "sort-asc": "Sort \u2191", "sort-desc": "Sort \u2193", "undo": "Undo", "redo": "Redo"
  };
  var ACT_KEY = { undo: "Ctrl+Z", redo: "Ctrl+Y" };
  function canAct(name) {
    if (!sheet) return name === "undo" ? undo.length > 0 : name === "redo" ? redo.length > 0 : false;
    var dr = cur.r >= 1 ? cur.r - 1 : -1;
    if (!colAt(cur.c) && COL_ACTS.indexOf(name) >= 0) return false;
    switch (name) {
      case "row-del": return dr >= 0 && dr < sheet.rows.length;
      case "row-up": return dr >= 1 && dr < sheet.rows.length;
      case "row-down": return dr >= 0 && dr < sheet.rows.length - 1;
      case "col-del": return sheet.cols.length > 1;
      case "col-left": return cur.c >= 1;
      case "col-right": return cur.c < sheet.cols.length - 1;
      case "col-note": return !colMetaOff();
      case "undo": return undo.length > 0;
      case "redo": return redo.length > 0;
    }
    return true;
  }
  function actItems(names) {
    return names.map(function (n) {
      if (n === "-") return "-";
      return { label: ACT_LABEL[n], key: ACT_KEY[n], off: !canAct(n), run: function () { act(n); if (n !== "col-note") wrap.focus(); } };
    });
  }
  function decimalsItems() {
    var col = colAt(cur.c);
    if (!col) return [];
    var now = G.decimalsOf(col.decimals);
    return [null].concat(G.DECIMALS).map(function (d) {
      var on = now === d;
      return { label: "Decimals: " + (d == null ? "Auto" : d) + (on ? " \u2713" : ""), off: on || colMetaOff(), run: function () {
        var c = cur.c;
        change(function () { if (d == null) delete sheet.cols[c].decimals; else sheet.cols[c].decimals = d; });
        wrap.focus();
      } };
    });
  }
  function typeItems() {
    if (!colAt(cur.c)) return [];
    return G.TYPES.map(function (t) {
      var name = t.charAt(0).toUpperCase() + t.slice(1);
      var on = sheet.cols[cur.c].type === t;
      return { label: "Type: " + name + (on ? " \u2713" : ""), off: on || colMetaOff(), run: function () {
        var c = cur.c;
        if (sheet.cols[c].type !== t) change(function () { sheet.cols[c].type = t; });
        wrap.focus();
      } };
    });
  }
  function closeMenu(refocus) {
    if (!ctxEl) return;
    ctxEl.remove(); ctxEl = null;
    var back = ctxBack; ctxBack = null;
    if (refocus && back && document.contains(back)) back.focus({ preventScroll: true });
  }
  function showMenu(items, x, y, back) {
    closeMenu(false);
    var menu = document.createElement("div");
    menu.className = "sht-ctx"; menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", "Actions");
    items.forEach(function (it) {
      if (it === "-") {
        if (!menu.lastChild || menu.lastChild.className === "sht-ctx-sep") return;
        var sep = document.createElement("div"); sep.className = "sht-ctx-sep"; sep.setAttribute("role", "separator");
        menu.appendChild(sep); return;
      }
      var b = document.createElement("button");
      b.type = "button"; b.className = "sht-ctx-item"; b.setAttribute("role", "menuitem"); b.tabIndex = -1;
      var l = document.createElement("span"); l.textContent = it.label; b.appendChild(l);
      if (it.key) { var k = document.createElement("span"); k.className = "kbd"; k.textContent = it.key; b.appendChild(k); }
      if (it.off) b.disabled = true;
      if (it.danger) b.classList.add("is-danger");
      b.addEventListener("mousedown", function (e) { e.preventDefault(); });
      b.addEventListener("click", function () { closeMenu(false); it.run(); });
      menu.appendChild(b);
    });
    if (menu.lastChild && menu.lastChild.className === "sht-ctx-sep") menu.removeChild(menu.lastChild);
    menu.addEventListener("keydown", function (e) {
      var btns = Array.prototype.filter.call(menu.querySelectorAll(".sht-ctx-item"), function (b) { return !b.disabled; });
      var at = btns.indexOf(document.activeElement), to = -1;
      if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); closeMenu(true); return; }
      if (e.key === "ArrowDown") to = at < 0 ? 0 : (at + 1) % btns.length;
      else if (e.key === "ArrowUp") to = at < 0 ? btns.length - 1 : (at - 1 + btns.length) % btns.length;
      else if (e.key === "Home") to = 0;
      else if (e.key === "End") to = btns.length - 1;
      if (to >= 0 && btns[to]) { e.preventDefault(); btns[to].focus(); }
    });
    document.body.appendChild(menu);
    var pad = 6, box = menu.getBoundingClientRect();
    menu.style.left = Math.max(pad, Math.min(x, window.innerWidth - box.width - pad)) + "px";
    menu.style.top = Math.max(pad, Math.min(y, window.innerHeight - box.height - pad)) + "px";
    ctxEl = menu; ctxBack = back || null;
    var first = menu.querySelector(".sht-ctx-item:not(:disabled)");
    if (first) first.focus({ preventScroll: true });
  }
  // cc.spl: text fields (formula bar, notes) take the shared text menu from dsc-load (spelling, Cut/Copy/Paste);
  // SHEET only adds Hide notes to it in the notes.
  (window.__spellExtras = window.__spellExtras || []).push(function (t) {
    if (!t || !t.closest || !t.closest("#notesFlow") || !sheet || flow.contentEditable !== "true") return null;
    return [{ label: "Hide notes", run: function () { setNotesOpen(false); wrap.focus(); } }];
  });
  function clipText(use) {
    if (!navigator.clipboard || !navigator.clipboard.readText) return say("Paste with Ctrl+V here", true);
    navigator.clipboard.readText().then(function (t) { if (t) use(t); }, function () { say("Paste with Ctrl+V here (the browser kept the clipboard closed)", true); });
  }
  function gridCopy(cut) { wrap.focus(); document.execCommand(cut ? "cut" : "copy"); }
  function menuFor(t) {
    if (t.closest("dialog, .sht-ctx")) return null;
    if (t.closest("#notesFlow") || t === fx || t.closest("input, textarea") || t.isContentEditable) return null; // cc.spl: never a text field
    var item = t.closest(".shelf-list button");
    if (item) {
      var e = item._entry;
      var out = [];
      if (e && e.kind === "dir") out.push({ label: "Open folder", run: function () { browse(shelf.c, e.rel); } });
      if (e && e.kind === "sheet") out.push(
        { label: "Open", off: isOpen(e.rel), run: function () { openSheet(shelf.c, e.rel); } },
        "-",
        { label: "Rename\u2026", run: function () { renameSheet(e, item); } },
        { label: "Move to\u2026", run: function () { moveSheetPick(e, item); } },
        "-",
        { label: "Delete\u2026", danger: true, run: function () { deleteSheet(e); } });
      return out.concat(["-"], shelfItems(item));
    }
    if (t.closest("#shelf") && !t.closest("select, input")) return shelfItems(t);
    if (!sheet || !gridEl.contains(t) || editing) return null;
    var letter = t.closest('[data-kind="letter"]');
    if (letter) {
      if (+letter.dataset.c !== cur.c || anchor) moveTo(cur.r, +letter.dataset.c, false, true);
      return typeItems().concat(["-"], decimalsItems(), ["-"], actItems(["col-note", "-", "col-add", "col-del", "col-left", "col-right", "-", "sort-asc", "sort-desc"]));
    }
    var gut = t.closest("[data-row]");
    if (gut) {
      if (+gut.dataset.row !== cur.r || anchor) moveTo(+gut.dataset.row, cur.c, false, true);
      return actItems(["row-add", "row-del", "row-up", "row-down"]);
    }
    var cell = t.closest("[data-r]");
    if (!cell) return null;
    var r = +cell.dataset.r, c = +cell.dataset.c;
    if (!inBlock(r, c) && !(r === cur.r && c === cur.c)) moveTo(r, c, false, true); // no scroll: a scroll closes the menu
    var edit = [
      { label: r === 0 ? "Rename column" : "Edit cell", key: "F2", run: function () { startEdit(null); } },
      "-",
      { label: "Cut", key: "Ctrl+X", run: function () { gridCopy(true); } },
      { label: "Copy", key: "Ctrl+C", run: function () { gridCopy(false); } },
      { label: "Paste", key: "Ctrl+V", run: function () { wrap.focus(); clipText(pasteText); } },
      { label: "Clear", key: "Delete", run: function () { clearBlock(); wrap.focus(); } },
      "-"
    ];
    if (r === 0) return edit.concat(typeItems(), ["-"], decimalsItems(), ["-"], actItems(["col-note", "-", "col-add", "col-del", "col-left", "col-right", "-", "sort-asc", "sort-desc", "-", "undo", "redo"]));
    return edit.concat(actItems(["row-add", "row-del", "row-up", "row-down", "-", "col-add", "col-del", "col-left", "col-right", "-", "sort-asc", "sort-desc", "col-note", "-", "undo", "redo"]));
  }
  function shelfItems(anchorEl) {
    var out = [{ label: "New sheet\u2026", run: function () { newSheet(anchorEl || $("newSheet")); } }];
    if (shelf.c === "sht-sheets") out.push({ label: "New folder\u2026", run: function () { newFolder(anchorEl || $("newSheet")); } });
    out.push({ label: "Up one folder", off: !shelf.rel, run: function () { $("folderUp").click(); } });
    return out;
  }
  document.addEventListener("contextmenu", function (e) {
    var t = e.target instanceof Element ? e.target : null;
    clearTimeout(lpTimer); lpTimer = 0;
    if (!t) return;
    if (t.closest(".sht-ctx")) { e.preventDefault(); return; }
    if (e.shiftKey) { closeMenu(false); return; }
    var items = menuFor(t);
    if (!items || !items.length) { closeMenu(false); return; }
    e.preventDefault();
    var x = e.clientX, y = e.clientY;
    var back = t === fx || t.closest("#notesFlow") ? (t === fx ? fx : flow) : t.closest(".shelf-list button") || (gridEl.contains(t) ? wrap : null);
    if (!x && !y) { var rc = (back || t).getBoundingClientRect(); x = rc.left + 12; y = rc.top + 12; }
    showMenu(items, x, y, back);
  });
  document.addEventListener("touchstart", function (e) {
    clearTimeout(lpTimer); lpTimer = 0;
    var t = e.target instanceof Element ? e.target : null;
    if (!t || e.touches.length !== 1 || t.closest(".sht-ctx")) return;
    var pt = e.touches[0];
    lpPoint = { x: pt.clientX, y: pt.clientY, t: t };
    lpTimer = setTimeout(function () {
      lpTimer = 0;
      var items = lpPoint && menuFor(lpPoint.t);
      if (!items || !items.length) return;
      lpFired = true;
      showMenu(items, lpPoint.x, lpPoint.y, gridEl.contains(lpPoint.t) ? wrap : null);
    }, 600);
  }, { passive: true });
  document.addEventListener("touchmove", function (e) {
    if (!lpPoint || !lpTimer) return;
    var pt = e.touches[0];
    if (Math.abs(pt.clientX - lpPoint.x) > 10 || Math.abs(pt.clientY - lpPoint.y) > 10) { clearTimeout(lpTimer); lpTimer = 0; }
  }, { passive: true });
  ["touchend", "touchcancel"].forEach(function (n) {
    document.addEventListener(n, function (e) {
      clearTimeout(lpTimer); lpTimer = 0;
      if (lpFired) { lpFired = false; if (e.cancelable) e.preventDefault(); } // no tap lands on the menu that just opened
    }, { passive: false });
  });
  document.addEventListener("pointerdown", function (e) {
    if (ctxEl && !(e.target instanceof Element && e.target.closest(".sht-ctx"))) closeMenu(false);
  }, true);
  document.addEventListener("keydown", function (e) { if (ctxEl && e.key === "Escape") { e.preventDefault(); closeMenu(true); } }, true);
  window.addEventListener("resize", function () { closeMenu(false); });
  window.addEventListener("blur", function () { closeMenu(false); });
  document.addEventListener("scroll", function (e) { if (ctxEl && !ctxEl.contains(e.target)) closeMenu(false); }, true);

  // ---------- a small themed ask (name, column note) ----------
  function ask(o) {
    var dlg = $("modal"), input = $("modalInput"), area = $("modalText"), pick = $("modalPick"), msg = $("modalMsg");
    $("modalTitle").textContent = o.title; $("modalOk").textContent = o.ok || "OK"; $("modalErr").textContent = "";
    $("modalOk").classList.toggle("is-danger", !!o.danger);
    msg.textContent = o.text || ""; msg.hidden = !o.text;
    pick.innerHTML = "";
    (o.choices || []).forEach(function (ch) { var op = document.createElement("option"); op.value = ch.value; op.textContent = ch.label; pick.appendChild(op); });
    var kind = o.choices ? "pick" : o.text ? "none" : o.multi ? "multi" : "line";
    input.hidden = kind !== "line"; area.hidden = kind !== "multi"; pick.hidden = kind !== "pick";
    var field = kind === "multi" ? area : kind === "pick" ? pick : kind === "line" ? input : $("modalOk");
    if (kind !== "none") field.value = o.value || "";
    input.placeholder = o.placeholder || "";
    dlg.classList.toggle("is-pop", !!o.anchor);
    dlg.style.left = dlg.style.top = "";
    return new Promise(function (done) {
      function finish(v) {
        $("modalForm").removeEventListener("submit", onOk); $("modalCancel").removeEventListener("click", onCancel);
        dlg.removeEventListener("cancel", onCancel); pick.removeEventListener("keydown", onPickKey);
        if (dlg.open) dlg.close();
        done(v);
      }
      var busy = false;
      function onOk(e) {
        e.preventDefault();
        if (!o.submit) return finish(field.value);
        if (busy) return;
        busy = true; $("modalOk").disabled = true; $("modalErr").textContent = "";
        o.submit(field.value).then(function (why) {
          busy = false; $("modalOk").disabled = false;
          if (why) { $("modalErr").textContent = why; field.focus(); field.select(); return; }
          finish(field.value);
        });
      }
      function onCancel(e) { if (e) e.preventDefault(); finish(null); }
      function onPickKey(e) { if (e.key === "Enter") onOk(e); } // a select does not submit its form on Enter
      pick.addEventListener("keydown", onPickKey);
      $("modalForm").addEventListener("submit", onOk); $("modalCancel").addEventListener("click", onCancel);
      dlg.addEventListener("cancel", onCancel);
      dlg.showModal();
      if (o.anchor) { // a small popover under what opened it, kept on screen
        var r = o.anchor.getBoundingClientRect(), w = dlg.offsetWidth, h = dlg.offsetHeight;
        var top = r.bottom + 6;
        if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
        dlg.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + "px";
        dlg.style.top = top + "px";
      }
      field.focus();
      if (kind === "line" && field.value) field.select();
    });
  }
  window.DSC_ASK = function (title, label) { return ask({ title: title + (label ? " \u00b7 " + label : ""), value: "" }); };

  window.addEventListener("beforeunload", function () { if (saveTimer && !stale) save(); });

  // ---------- start ----------
  render();
  browse(null, null).then(function (res) {
    var open = res && res.open ? String(res.open) : "";
    var bar = open.indexOf("|");
    if (bar > 0) openSheet(open.slice(0, bar), open.slice(bar + 1));
  });
  window.SHT_PAGE = { save: save, state: function () { return { src: src, sheet: sheet, cur: cur, undo: undo.length, redo: redo.length }; } };
})();
