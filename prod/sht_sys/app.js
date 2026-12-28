/* SHEET (bb.sht) · Voss Pocket Ledger Frontend */
(function () {
  "use strict";

  const SHT = window.SHT;
  if (!SHT) throw new Error("grid.js must load before app.js");

  const TAB_HEX = {
    marigold: "#F2C96B",
    sage: "#7AC8A1",
    periwinkle: "#9BB3E6",
  };
  const TAG_PIGMENTS = ["marigold", "coral", "plum", "slate", "sage", "cobalt"];
  const ZOOM_STEPS = [80, 90, 100, 110, 125];
  const MAX_UNDO = 50;

  const state = {
    cid: "sht-sheets",
    tree: null,
    activeRel: null,
    activeFolder: null,
    activeTitle: "",
    sheet: null,
    sheetKind: "csv",
    hadSidecar: false,
    rev: "",
    manualSnapshot: null,
    sortState: null,
    values: null,
    display: null,
    sel: { r: 1, c: 0, r2: 1, c2: 0 },
    perSheetMem: {},
    editing: null,
    undoStack: [],
    redoStack: [],
    saveTimer: null,
    saveStatus: "saved",
    saveError: "",
    zoomIdx: 2,
    ctxRowEl: null,
    toastTimer: null,
    toastUndoFn: null,
    dragPayload: null,
    isBlankHint: false,
    notesState: "none",
    filterQ: "",
    railShut: false,
    railQuery: "",
  };

  const $ = (id) => document.getElementById(id);
  const el = {
    drawerToggle: $("drawerToggle"),
    drawerScrim: $("drawerScrim"),
    sidebar: $("sidebar"),
    sidebarCount: $("sidebarCount"),
    sidebarTree: $("sidebarTree"),
    btnNewSheet: $("btnNewSheet"),
    btnNewFolder: $("btnNewFolder"),
    btnEmptyNewSheet: $("btnEmptyNewSheet"),
    bcFolder: $("bcFolder"),
    bcSlash: $("bcSlash"),
    bcSheet: $("bcSheet"),
    bcRenameInput: $("bcRenameInput"),
    savedBadge: $("savedBadge"),
    savedText: $("savedText"),
    btnUndo: $("btnUndo"),
    btnRedo: $("btnRedo"),
    btnType: $("btnType"),
    typeBtnChip: $("typeBtnChip"),
    typeBtnLabel: $("typeBtnLabel"),
    btnTint: $("btnTint"),
    btnAlign: $("btnAlign"),
    alignIcon: $("alignIcon"),
    btnSort: $("btnSort"),
    btnOverflow: $("btnOverflow"),
    statChip: $("statChip"),
    btnExport: $("btnExport"),
    cellAddr: $("cellAddr"),
    fxWell: $("fxWell"),
    fxHighlight: $("fxHighlight"),
    fxInput: $("fxInput"),
    fxPreview: $("fxPreview"),
    gridWrap: $("gridWrap"),
    ledgerTable: $("ledgerTable"),
    ledgerTail: $("ledgerTail"),
    noSheetsEmpty: $("noSheetsEmpty"),
    statusLeft: $("statusLeft"),
    statusSel: $("statusSel"),
    btnZoom: $("btnZoom"),
    typePopover: $("typePopover"),
    typeGrid: $("typeGrid"),
    decRow: $("decRow"),
    decMinus: $("decMinus"),
    decVal: $("decVal"),
    decPlus: $("decPlus"),
    decPreview: $("decPreview"),
    unitRow: $("unitRow"),
    unitInput: $("unitInput"),
    unitChips: $("unitChips"),
    tintPopover: $("tintPopover"),
    tintSwatches: $("tintSwatches"),
    sortPopover: $("sortPopover"),
    tagPopover: $("tagPopover"),
    tagFilterInput: $("tagFilterInput"),
    tagList: $("tagList"),
    tagGlyphRow: $("tagGlyphRow"),
    tagClearBtn: $("tagClearBtn"),
    ctxMenu: $("ctxMenu"),
    ctxSubmenu: $("ctxSubmenu"),
    vossModalBackdrop: $("vossModalBackdrop"),
    vossModalTitle: $("vossModalTitle"),
    vossModalBody: $("vossModalBody"),
    vossModalActions: $("vossModalActions"),
    cellTooltip: $("cellTooltip"),
    vossToast: $("vossToast"),
    vossToastMsg: $("vossToastMsg"),
    vossToastUndo: $("vossToastUndo"),
  };

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function apiGet(url) {
    const r = await fetch(url, { cache: "no-store" });
    return r.json();
  }

  async function apiPost(url, body) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    return r.json();
  }

  function isHosted() {
    return document.documentElement.getAttribute("data-rw-framed") === "true" ||
      document.documentElement.getAttribute("data-rosewood-hosted") === "true";
  }
  function toastKind(msg, kind) {
    if (kind) return kind;
    const m = String(msg || "");
    if (/^could not\b|\bfailed\b|\bcouldn't\b/i.test(m)) return "error";
    if (/^press ctrl\+v/i.test(m)) return "warn";
    if (/^(saved|exported|duplicated|deleted|moved)\b/i.test(m)) return "success";
    return "info";
  }
  function showToast(msg, undoFn, kind) {
    kind = toastKind(msg, kind);
    try {
      document.dispatchEvent(new CustomEvent("rw:toast", { detail: { rom: "cc.sht", text: msg, kind: kind } }));
      // Undo toasts keep their local Undo button, so they only reach the Mira session log (no second host toast).
      if (window.parent && window.parent !== window) window.parent.postMessage({ type: undoFn ? "rosewood:log" : "rosewood:toast", rom: "cc.sht", source: "roseCELL", message: msg, kind: kind }, "*");
    } catch (err) {}
    // Hosted: Rosewood OS paints the one toast from the message above; never draw a second one here.
    // Undo toasts keep their local Undo button.
    if (isHosted() && !undoFn) {
      clearTimeout(state.toastTimer);
      el.vossToast.hidden = true;
      state.toastUndoFn = null;
      return;
    }
    clearTimeout(state.toastTimer);
    el.vossToastMsg.textContent = msg;
    state.toastUndoFn = undoFn || null;
    el.vossToastUndo.hidden = !undoFn;
    el.vossToast.hidden = false;
    state.toastTimer = setTimeout(() => {
      el.vossToast.hidden = true;
      state.toastUndoFn = null;
    }, undoFn ? 6000 : 2400);
  }

  function setSaveStatus(status, errMsg) {
    state.saveStatus = status;
    state.saveError = errMsg || "";
    el.savedBadge.className = "saved-badge is-" + status;
    el.savedText.textContent = status === "saving" ? "saving…" : status;
    el.savedBadge.setAttribute("data-tip", errMsg || (status === "saved" ? "All changes saved" : "Saving changes…"));
  }

  function closeAllPopovers() {
    el.typePopover.hidden = true;
    el.tintPopover.hidden = true;
    el.sortPopover.hidden = true;
    el.tagPopover.hidden = true;
    el.ctxMenu.hidden = true;
    el.ctxSubmenu.hidden = true;
    el.btnType.setAttribute("aria-expanded", "false");
    el.btnTint.setAttribute("aria-expanded", "false");
    el.btnSort.setAttribute("aria-expanded", "false");
    if (el.btnOverflow) el.btnOverflow.setAttribute("aria-expanded", "false");
    if (el.btnMore) el.btnMore.setAttribute("aria-expanded", "false");
    if (cartBtn) cartBtn.setAttribute("aria-expanded", "false");
    if (state.ctxRowEl) {
      state.ctxRowEl.classList.remove("rclick-target");
      state.ctxRowEl = null;
    }
  }

  function positionPopover(pop, anchorRect, alignRight) {
    pop.hidden = false;
    const pw = pop.offsetWidth || 240;
    const ph = pop.offsetHeight || 160;
    let left = alignRight ? anchorRect.right - pw : anchorRect.left;
    let top = anchorRect.bottom + 6;
    if (left + pw > window.innerWidth - 8) left = window.innerWidth - pw - 8;
    if (left < 8) left = 8;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, anchorRect.top - ph - 6);
    pop.style.left = Math.round(left) + "px";
    pop.style.top = Math.round(top) + "px";
  }

  function positionAtPoint(pop, x, y) {
    pop.hidden = false;
    const pw = pop.offsetWidth || 224;
    const ph = pop.offsetHeight || 180;
    let left = x;
    let top = y;
    if (left + pw > window.innerWidth - 8) left = window.innerWidth - pw - 8;
    if (top + ph > window.innerHeight - 8) top = window.innerHeight - ph - 8;
    if (left < 8) left = 8;
    if (top < 8) top = 8;
    pop.style.left = Math.round(left) + "px";
    pop.style.top = Math.round(top) + "px";
  }

  function selBounds() {
    return {
      r0: Math.min(state.sel.r, state.sel.r2),
      r1: Math.max(state.sel.r, state.sel.r2),
      c0: Math.min(state.sel.c, state.sel.c2),
      c1: Math.max(state.sel.c, state.sel.c2),
    };
  }

  function isGhostPos(r, c) {
    if (!state.sheet) return false;
    return r > state.sheet.rows.length || c >= state.sheet.cols.length;
  }

  function addrOf(r, c) {
    return SHT.colLetter(c) + String(r);
  }

  function evaluateVoss(sheet) {
    const shifted = {
      cols: sheet.cols,
      rows: sheet.rows.map((row) =>
        row.map((raw) => {
          const s = String(raw == null ? "" : raw);
          if (s.charAt(0) !== "=") return s;
          return "=" + shiftFormulaRows(s.slice(1), 1);
        })
      ),
    };
    return SHT.evaluate(shifted);
  }

  function shiftFormulaRows(src, delta) {
    let out = "";
    let i = 0;
    let inQ = false;
    while (i < src.length) {
      const ch = src.charAt(i);
      if (ch === '"') {
        inQ = !inQ;
        out += ch;
        i++;
        continue;
      }
      if (!inQ) {
        const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,6})(?![A-Za-z0-9_(])/.exec(src.slice(i));
        if (m && (i === 0 || !/[A-Za-z0-9_.]/.test(src.charAt(i - 1)))) {
          const r = parseInt(m[4], 10) + delta;
          out += m[1] + m[2] + m[3] + String(Math.max(1, r));
          i += m[0].length;
          continue;
        }
      }
      out += ch;
      i++;
    }
    return out;
  }

  function shiftRelativeFormula(src, dr, dc) {
    if (src.charAt(0) !== "=") return src;
    const body = src.slice(1);
    let out = "";
    let i = 0;
    let inQ = false;
    while (i < body.length) {
      const ch = body.charAt(i);
      if (ch === '"') {
        inQ = !inQ;
        out += ch;
        i++;
        continue;
      }
      if (!inQ) {
        const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,6})(?![A-Za-z0-9_(])/.exec(body.slice(i));
        if (m && (i === 0 || !/[A-Za-z0-9_.]/.test(body.charAt(i - 1)))) {
          const nc = m[1] ? SHT.colIndex(m[2].toUpperCase()) : Math.max(0, SHT.colIndex(m[2].toUpperCase()) + dc);
          const nr = m[3] ? parseInt(m[4], 10) : Math.max(1, parseInt(m[4], 10) + dr);
          out += m[1] + SHT.colLetter(nc) + m[3] + String(nr);
          i += m[0].length;
          continue;
        }
      }
      out += ch;
      i++;
    }
    return "=" + out;
  }

  function recompute() {
    if (!state.sheet) {
      state.values = null;
      state.display = null;
      return;
    }
    state.values = evaluateVoss(state.sheet);
    state.display = state.values.map((row, r) =>
      row.map((v, c) => {
        if (r === 0) return String(v);
        const col = state.sheet.cols[c];
        // Text columns show exactly what was typed (e.g. "15%" stays "15%", not 0.15).
        if ((col.type || "text") === "text") {
          const raw = String((state.sheet.rows[r - 1] && state.sheet.rows[r - 1][c]) != null ? state.sheet.rows[r - 1][c] : "");
          if (raw.charAt(0) !== "=") return raw;
        }
        return SHT.formatValue(v, col.type, col.decimals, col.unit);
      })
    );
  }

  function pushUndo(label) {
    if (!state.sheet) return;
    state.undoStack.push({
      label: label || "Edit",
      sheet: SHT.clone(state.sheet),
      sel: Object.assign({}, state.sel),
      sortState: state.sortState ? Object.assign({}, state.sortState) : null,
    });
    if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
    state.redoStack = [];
    updateUndoButtons();
  }

  function doUndo() {
    if (!state.undoStack.length || !state.sheet) return;
    state.redoStack.push({
      sheet: SHT.clone(state.sheet),
      sel: Object.assign({}, state.sel),
      sortState: state.sortState ? Object.assign({}, state.sortState) : null,
    });
    const snap = state.undoStack.pop();
    state.sheet = snap.sheet;
    state.sel = snap.sel;
    state.sortState = snap.sortState;
    recompute();
    renderAll();
    scheduleSave();
    updateUndoButtons();
  }

  function doRedo() {
    if (!state.redoStack.length || !state.sheet) return;
    state.undoStack.push({
      sheet: SHT.clone(state.sheet),
      sel: Object.assign({}, state.sel),
      sortState: state.sortState ? Object.assign({}, state.sortState) : null,
    });
    const snap = state.redoStack.pop();
    state.sheet = snap.sheet;
    state.sel = snap.sel;
    state.sortState = snap.sortState;
    recompute();
    renderAll();
    scheduleSave();
    updateUndoButtons();
  }

  function updateUndoButtons() {
    el.btnUndo.hidden = !state.undoStack.length;
    el.btnRedo.hidden = !state.redoStack.length;
  }

  function scheduleSave() {
    if (!state.activeRel || !state.sheet) return;
    setSaveStatus("saving");
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(flushSave, 300);
  }

  async function flushSave() {
    if (!state.activeRel || !state.sheet) return;
    if (window.RCNotes) RCNotes.read();
    const text = SHT.fileAdapter.save(state.sheet, state.sheetKind);
    const notes = SHT.fileAdapter.sidecar(state.sheet, state.hadSidecar);
    const widths = state.sheet.cols.map((c) => c.width || SHT.DEFAULT_WIDTH);
    try {
      const res = await apiPost("/api/save", {
        c: state.cid,
        rel: state.activeRel,
        text: text,
        notes: notes,
        rev: state.rev,
        widths: widths,
      });
      if (res && res.ok) {
        if (res.rev) state.rev = res.rev;
        if (notes != null) state.hadSidecar = true;
        setSaveStatus("saved");
      } else {
        setSaveStatus("unsaved", (res && res.error) || "Save failed");
      }
    } catch (e) {
      setSaveStatus("unsaved", "Network error while saving");
    }
  }

  async function loadTree(openRelAfter) {
    const res = await apiGet("/api/tree?c=" + encodeURIComponent(state.cid));
    if (!res || !res.ok) return;
    state.tree = res;
    state.cid = res.connection.id;
    renderSidebar();

    if (openRelAfter) {
      await openSheet(openRelAfter);
      return;
    }

    if (!state.activeRel) {
      const allRels = collectAllSheetRels();
      let target = null;
      if (res.open && res.open.indexOf("|") > 0) {
        const parts = res.open.split("|");
        if (parts[0] === state.cid && allRels.indexOf(parts[1]) >= 0) target = parts[1];
      }
      if (!target && allRels.length) target = allRels[0];
      if (target) await openSheet(target);
      else showEmptyNoSheets();
    }
  }

  function collectAllSheetRels() {
    if (!state.tree) return [];
    const out = [];
    state.tree.folders.forEach((f) => f.sheets.forEach((s) => out.push(s.rel)));
    state.tree.unfiled.forEach((s) => out.push(s.rel));
    return out;
  }

  function findFolderForRel(rel) {
    if (!state.tree || !rel) return null;
    for (let i = 0; i < state.tree.folders.length; i++) {
      const f = state.tree.folders[i];
      if (f.sheets.some((s) => s.rel === rel)) return f;
    }
    return null;
  }

  function folderSvg(tab) {
    const fill = TAB_HEX[tab] || TAB_HEX.marigold;
    return '<svg width="16" height="14" viewBox="0 0 16 14" fill="none" aria-hidden="true">' +
      '<path d="M1 3.2C1 2.26 1.76 1.5 2.7 1.5H5.8L7.2 3.1H13.3C14.24 3.1 15 3.86 15 4.8V11.3C15 12.24 14.24 13 13.3 13H2.7C1.76 13 1 12.24 1 11.3V3.2Z" fill="' + fill + '" stroke="#2A241E" stroke-width="1.2"/>' +
      '<path d="M1.5 5.2H14.5" stroke="#2A241E" stroke-width="0.9" stroke-opacity="0.35"/>' +
      '</svg>';
  }

  function sheetSvg(active) {
    const stroke = active ? "#2A241E" : "#8B7F6E";
    const grid = active ? "#C8BDA8" : "#D8CEBC";
    const sw = active ? "1.15" : "1.1";
    return '<svg width="13" height="14" viewBox="0 0 13 14" fill="none" aria-hidden="true">' +
      '<rect x="1" y="1" width="11" height="12" rx="2" fill="#FDFBF5" stroke="' + stroke + '" stroke-width="' + sw + '"/>' +
      '<path d="M1.5 4.5H11.5M5 4.5V12.5M1.5 8.5H11.5" stroke="' + grid + '" stroke-width="1"/>' +
      '</svg>';
  }

  function renderSidebar() {
    if (!state.tree) return;
    el.sidebarCount.textContent = String(state.tree.totalSheets || 0);
    el.sidebarTree.innerHTML = "";

    state.tree.folders.forEach((folder) => {
      const grp = document.createElement("div");
      grp.className = "folder-group";
      grp.dataset.folderRel = folder.rel;

      const row = document.createElement("div");
      row.className = "folder-row";
      row.dataset.folderRel = folder.rel;
      row.draggable = true;
      row.innerHTML =
        '<span class="folder-chev">' + (folder.collapsed ? "▸" : "▾") + '</span>' +
        folderSvg(folder.tab) +
        '<span class="folder-name">' + escHtml(folder.name) + '</span>' +
        '<span class="folder-qty">' + folder.sheets.length + '</span>' +
        '<button type="button" class="dots-pill" data-tip="Folder actions" aria-label="Folder actions">···</button>';

      row.addEventListener("click", (e) => {
        if (e.target.closest(".dots-pill") || e.target.closest("input")) return;
        toggleFolderCollapse(folder);
      });
      row.addEventListener("dblclick", (e) => {
        if (e.target.closest(".dots-pill")) return;
        e.stopPropagation();
        startInlineFolderRename(row, folder);
      });
      row.addEventListener("contextmenu", (e) => {
        if (isEditableTarget(e.target)) return;
        e.preventDefault();
        openFolderMenu(folder, row, e.clientX, e.clientY);
      });
      row.querySelector(".dots-pill").addEventListener("click", (e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        openFolderMenu(folder, row, r.right, r.bottom + 4, true);
      });

      let expandTimer = null;
      row.addEventListener("dragstart", (e) => {
        state.dragPayload = { kind: "folder", rel: folder.rel };
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "folder:" + folder.rel);
      });
      row.addEventListener("dragover", (e) => {
        if (!state.dragPayload) return;
        e.preventDefault();
        row.classList.add("drop-target");
        if (state.dragPayload.kind === "sheet" && folder.collapsed && !expandTimer) {
          expandTimer = setTimeout(() => {
            toggleFolderCollapse(folder, false);
            expandTimer = null;
          }, 400);
        }
      });
      row.addEventListener("dragleave", () => {
        row.classList.remove("drop-target");
        clearTimeout(expandTimer);
        expandTimer = null;
      });
      row.addEventListener("drop", async (e) => {
        e.preventDefault();
        row.classList.remove("drop-target");
        clearTimeout(expandTimer);
        expandTimer = null;
        if (!state.dragPayload) return;
        const p = state.dragPayload;
        state.dragPayload = null;
        if (p.kind === "sheet") {
          await moveSheetToFolder(p.rel, folder.rel, folder.name);
        } else if (p.kind === "folder" && p.rel !== folder.rel) {
          await reorderFolders(p.rel, folder.rel);
        }
      });

      grp.appendChild(row);

      if (!folder.collapsed) {
        const list = document.createElement("div");
        list.className = "sheet-list";
        if (!folder.sheets.length) {
          const hint = document.createElement("div");
          hint.className = "folder-empty-hint";
          hint.textContent = "No sheets yet — click + Sheet";
          list.appendChild(hint);
        } else {
          folder.sheets.forEach((s) => list.appendChild(buildSheetRow(s)));
        }
        grp.appendChild(list);
      }
      el.sidebarTree.appendChild(grp);
    });

    if (state.tree.unfiled.length) {
      const sec = document.createElement("div");
      sec.className = "unfiled-section";
      const lbl = document.createElement("div");
      lbl.className = "unfiled-label";
      lbl.textContent = "Unfiled";
      sec.appendChild(lbl);
      state.tree.unfiled.forEach((s) => sec.appendChild(buildSheetRow(s)));
      el.sidebarTree.appendChild(sec);
    }
  }

  function buildSheetRow(s) {
    const active = s.rel === state.activeRel;
    const item = document.createElement("div");
    item.className = "sheet-item" + (active ? " active" : "");
    item.dataset.sheetRel = s.rel;
    item.draggable = true;
    item.innerHTML =
      sheetSvg(active) +
      '<span class="sheet-item-name">' + escHtml(s.name) + '</span>' +
      '<button type="button" class="dots-pill" data-tip="Sheet actions" aria-label="Sheet actions">···</button>';

    item.addEventListener("click", (e) => {
      if (e.target.closest(".dots-pill") || e.target.closest("input")) return;
      openSheet(s.rel);
      if (isNarrow()) closeDrawer();
    });
    item.addEventListener("dblclick", (e) => {
      if (e.target.closest(".dots-pill")) return;
      e.stopPropagation();
      startInlineSheetRename(item, s);
    });
    item.addEventListener("contextmenu", (e) => {
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      openSheetMenu(s, item, e.clientX, e.clientY);
    });
    item.querySelector(".dots-pill").addEventListener("click", (e) => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      openSheetMenu(s, item, r.right, r.bottom + 4, true);
    });

    item.addEventListener("dragstart", (e) => {
      state.dragPayload = { kind: "sheet", rel: s.rel };
      item.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", "sheet:" + s.rel);
    });
    item.addEventListener("dragend", () => {
      item.classList.remove("dragging");
      state.dragPayload = null;
    });

    return item;
  }

  el.sidebarTree.addEventListener("dragover", (e) => {
    if (state.dragPayload && state.dragPayload.kind === "sheet") e.preventDefault();
  });
  el.sidebarTree.addEventListener("drop", async (e) => {
    if (!state.dragPayload || state.dragPayload.kind !== "sheet") return;
    if (e.target.closest(".folder-row")) return;
    e.preventDefault();
    const p = state.dragPayload;
    state.dragPayload = null;
    await moveSheetToFolder(p.rel, "", "Unfiled");
  });

  async function toggleFolderCollapse(folder, forceCollapsed) {
    folder.collapsed = typeof forceCollapsed === "boolean" ? forceCollapsed : !folder.collapsed;
    renderSidebar();
    await apiPost("/api/folder/meta", { c: state.cid, rel: folder.rel, collapsed: folder.collapsed });
  }

  async function reorderFolders(fromRel, toRel) {
    const order = state.tree.folders.map((f) => f.rel);
    const fi = order.indexOf(fromRel);
    const ti = order.indexOf(toRel);
    if (fi < 0 || ti < 0) return;
    order.splice(fi, 1);
    order.splice(ti, 0, fromRel);
    await apiPost("/api/folder/meta", { c: state.cid, order: order });
    await loadTree();
  }

  function startInlineFolderRename(rowEl, folder) {
    const span = rowEl.querySelector(".folder-name");
    if (!span) return;
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "inline-rename-input";
    inp.value = folder.name;
    inp.maxLength = 60;
    span.replaceWith(inp);
    inp.focus();
    inp.select();

    let done = false;
    async function commit() {
      if (done) return;
      done = true;
      const val = inp.value.trim();
      if (!val || val === folder.name) {
        renderSidebar();
        return;
      }
      const res = await apiPost("/api/folder/rename", { c: state.cid, rel: folder.rel, name: val });
      if (res && res.ok) {
        if (state.activeRel && state.activeRel.indexOf(folder.rel + "/") === 0) {
          state.activeRel = res.rel + state.activeRel.slice(folder.rel.length);
        }
        await loadTree();
        renderBreadcrumb();
      } else {
        showToast((res && res.error) || "Could not rename folder", null, "error");
        renderSidebar();
      }
    }
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); commit(); }
      else if (e.key === "Escape") { done = true; renderSidebar(); }
    });
    inp.addEventListener("blur", commit);
  }

  function startInlineSheetRename(rowEl, sheetItem) {
    const span = rowEl.querySelector(".sheet-item-name");
    if (!span) return;
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "inline-rename-input";
    inp.value = sheetItem.name;
    inp.maxLength = 60;
    span.replaceWith(inp);
    inp.focus();
    inp.select();

    let done = false;
    async function commit() {
      if (done) return;
      done = true;
      const val = inp.value.trim();
      if (!val || val === sheetItem.name) {
        renderSidebar();
        return;
      }
      const res = await apiPost("/api/rename", { c: state.cid, rel: sheetItem.rel, name: val });
      if (res && res.ok) {
        if (state.activeRel === sheetItem.rel) {
          state.activeRel = res.rel;
          state.activeTitle = res.title;
        }
        await loadTree();
        renderBreadcrumb();
      } else {
        showToast((res && res.error) || "Could not rename sheet", null, "error");
        renderSidebar();
      }
    }
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); commit(); }
      else if (e.key === "Escape") { done = true; renderSidebar(); }
    });
    inp.addEventListener("blur", commit);
  }

  async function createNewSheet(folderRel) {
    const targetFolder = typeof folderRel === "string"
      ? folderRel
      : (state.activeFolder ? state.activeFolder.rel : "");
    const blankCsv = "Column A,Column B,Column C\n,,\n,,\n,,\n,,\n,,\n";
    const res = await apiPost("/api/new", {
      c: state.cid,
      folder: targetFolder,
      name: "Untitled Sheet",
      text: blankCsv,
    });
    if (!res || !res.ok) {
      showToast((res && res.error) || "Could not create sheet", null, "error");
      return;
    }
    await loadTree(res.rel);
    state.isBlankHint = true;
    renderLedgerTail();
    const rowEl = el.sidebarTree.querySelector('.sheet-item[data-sheet-rel="' + CSS.escape(res.rel) + '"]');
    if (rowEl) startInlineSheetRename(rowEl, { rel: res.rel, name: res.title });
  }

  async function createNewFolder() {
    const res = await apiPost("/api/folder", {
      c: state.cid,
      folder: "",
      name: "Untitled Folder",
    });
    if (!res || !res.ok) {
      showToast((res && res.error) || "Could not create folder", null, "error");
      return;
    }
    await loadTree();
    const rowEl = el.sidebarTree.querySelector('.folder-row[data-folder-rel="' + CSS.escape(res.rel) + '"]');
    const folder = state.tree.folders.find((f) => f.rel === res.rel);
    if (rowEl && folder) startInlineFolderRename(rowEl, folder);
  }

  async function moveSheetToFolder(sheetRel, targetFolderRel, targetFolderName) {
    const res = await apiPost("/api/move", { c: state.cid, rel: sheetRel, folder: targetFolderRel });
    if (!res || !res.ok) {
      showToast((res && res.error) || "Could not move sheet", null, "error");
      return;
    }
    if (res.same) return;
    if (state.activeRel === sheetRel) {
      state.activeRel = res.rel;
      state.activeTitle = res.title;
    }
    await loadTree();
    renderBreadcrumb();
    renderStatusBar();
    showToast("Moved to " + (targetFolderName || "Unfiled"));
  }

  async function duplicateSheetByRel(sheetRel) {
    const res = await apiPost("/api/duplicate", { c: state.cid, rel: sheetRel });
    if (!res || !res.ok) {
      showToast((res && res.error) || "Could not duplicate sheet", null, "error");
      return;
    }
    await loadTree(res.rel);
    showToast("Duplicated '" + res.title + "'");
  }

  async function deleteSheetByRel(sheetItem) {
    const folder = findFolderForRel(sheetItem.rel);
    const res = await apiPost("/api/delete", { c: state.cid, rel: sheetItem.rel });
    if (!res || !res.ok) {
      showToast((res && res.error) || "Could not delete sheet", null, "error");
      return;
    }
    const wasActive = state.activeRel === sheetItem.rel;
    if (wasActive) state.activeRel = null;
    await loadTree();
    if (wasActive) {
      const sameFolder = folder ? state.tree.folders.find((f) => f.rel === folder.rel) : null;
      const next = (sameFolder && sameFolder.sheets[0] && sameFolder.sheets[0].rel) || collectAllSheetRels()[0] || null;
      if (next) await openSheet(next);
      else showEmptyNoSheets();
    }
    showToast("Deleted '" + sheetItem.name + "'", async () => {
      const r = await apiPost("/api/restore", {
        c: state.cid,
        trash: res.trash,
        folder: folder ? folder.rel : "",
        name: sheetItem.name,
      });
      if (r && r.ok) await loadTree(r.rel);
    });
  }

  async function deleteFolderFlow(folder) {
    if (!folder.sheets.length) {
      const res = await apiPost("/api/folder/delete", { c: state.cid, rel: folder.rel, mode: "delete_all" });
      if (res && res.ok) {
        await loadTree();
        showToast("Deleted folder '" + folder.name + "'", async () => {
          const r = await apiPost("/api/restore", { c: state.cid, trash: res.trash, name: folder.name, tab: res.tab });
          if (r && r.ok) await loadTree();
        });
      }
      return;
    }

    const n = folder.sheets.length;
    const noun = n === 1 ? "1 sheet" : n + " sheets";
    el.vossModalTitle.textContent = "Delete folder '" + folder.name + "'?";
    el.vossModalBody.textContent = "This folder has " + noun + ".";
    el.vossModalActions.innerHTML = "";

    const btnUnfile = document.createElement("button");
    btnUnfile.type = "button";
    btnUnfile.className = "modal-btn primary";
    btnUnfile.textContent = "Move " + noun + " to Unfiled & delete folder";

    const btnDeleteAll = document.createElement("button");
    btnDeleteAll.type = "button";
    btnDeleteAll.className = "modal-btn danger";
    btnDeleteAll.textContent = n === 1 ? "Delete folder and its 1 sheet" : "Delete folder and all " + noun;

    const btnCancel = document.createElement("button");
    btnCancel.type = "button";
    btnCancel.className = "modal-btn";
    btnCancel.textContent = "Cancel";

    const closeModal = () => { el.vossModalBackdrop.hidden = true; };

    btnUnfile.addEventListener("click", async () => {
      closeModal();
      const res = await apiPost("/api/folder/delete", { c: state.cid, rel: folder.rel, mode: "unfile" });
      if (res && res.ok) {
        if (res.moved && state.activeRel) {
          const hit = res.moved.find((m) => m.old_rel === state.activeRel);
          if (hit) state.activeRel = hit.new_rel;
        }
        await loadTree();
        renderBreadcrumb();
        showToast("Moved " + noun + " to Unfiled & deleted '" + folder.name + "'");
      }
    });

    btnDeleteAll.addEventListener("click", async () => {
      closeModal();
      const res = await apiPost("/api/folder/delete", { c: state.cid, rel: folder.rel, mode: "delete_all" });
      if (res && res.ok) {
        if (state.activeRel && state.activeRel.indexOf(folder.rel + "/") === 0) {
          state.activeRel = null;
        }
        await loadTree();
        if (!state.activeRel) {
          const next = collectAllSheetRels()[0] || null;
          if (next) await openSheet(next);
          else showEmptyNoSheets();
        }
        showToast("Deleted folder '" + folder.name + "'", async () => {
          const r = await apiPost("/api/restore", { c: state.cid, trash: res.trash, name: folder.name, tab: res.tab });
          if (r && r.ok) await loadTree();
        });
      }
    });

    btnCancel.addEventListener("click", closeModal);
    el.vossModalActions.classList.remove("is-row");
    el.vossModalActions.append(btnUnfile, btnDeleteAll, btnCancel);
    el.vossModalBackdrop.hidden = false;
    btnUnfile.focus();
  }

  async function openSheet(rel) {
    if (state.saveTimer) { clearTimeout(state.saveTimer); state.saveTimer = null; await flushSave(); }
    else if (window.RCNotes) RCNotes.read();
    if (state.activeRel && state.sheet) {
      state.perSheetMem[state.activeRel] = {
        sel: Object.assign({}, state.sel),
        scrollTop: el.gridWrap.scrollTop,
        scrollLeft: el.gridWrap.scrollLeft,
      };
    }
    const res = await apiGet("/api/sheet?c=" + encodeURIComponent(state.cid) + "&rel=" + encodeURIComponent(rel));
    if (!res || !res.ok) {
      showToast((res && res.error) || "Could not open sheet", null, "error");
      return;
    }
    state.activeRel = rel;
    state.activeTitle = res.title || rel;
    state.activeFolder = findFolderForRel(rel);
    state.sheetKind = res.kind || "csv";
    state.hadSidecar = res.notes_state === "ours";
    state.notesState = res.notes_state || "none";
    state.rev = res.rev || "";
    state.filterQ = "";
    if ($("filter")) $("filter").value = "";
    state.sheet = SHT.fileAdapter.load(res.text || "", state.sheetKind, res.notes_state === "ours" ? res.notes : null);
    if (Array.isArray(res.widths)) {
      res.widths.forEach((w, i) => {
        if (state.sheet.cols[i] && isFinite(w)) state.sheet.cols[i].width = Math.max(72, Math.min(800, w));
      });
    }
    if (!state.sheet.rows.length) {
      state.sheet.rows.push(state.sheet.cols.map(() => ""));
    }
    state.undoStack = [];
    state.redoStack = [];
    state.sortState = null;
    state.manualSnapshot = null;
    state.editing = null;
    state.isBlankHint = state.sheet.rows.every((r) => r.every((v) => !String(v || "").trim()));

    const mem = state.perSheetMem[rel];
    if (mem && mem.sel) {
      state.sel = {
        r: Math.min(mem.sel.r, state.sheet.rows.length),
        c: Math.min(mem.sel.c, state.sheet.cols.length - 1),
        r2: Math.min(mem.sel.r2, state.sheet.rows.length),
        c2: Math.min(mem.sel.c2, state.sheet.cols.length - 1),
      };
    } else {
      state.sel = { r: 1, c: 0, r2: 1, c2: 0 };
    }

    el.noSheetsEmpty.hidden = true;
    recompute();
    if (window.RCNotes) RCNotes.paint(true);
    // Narrow windows (<= 760px): notes start collapsed so the sheet title and grid keep their room.
    if (window.RCNotes && notesNarrow()) RCNotes.setOpen(false);
    syncNotesButton();
    syncNotesScrim();
    setSaveStatus("saved");
    renderSidebar();
    renderAll();
    updateUndoButtons();
    if (mem) {
      el.gridWrap.scrollTop = mem.scrollTop || 0;
      el.gridWrap.scrollLeft = mem.scrollLeft || 0;
    }
  }

  function showEmptyNoSheets() {
    state.activeRel = null;
    state.activeFolder = null;
    state.activeTitle = "";
    state.sheet = null;
    state.values = null;
    state.display = null;
    el.ledgerTable.innerHTML = "";
    el.noSheetsEmpty.hidden = false;
    if (window.RCNotes) RCNotes.setOpen(false);
    syncNotesButton();
    renderBreadcrumb();
    renderToolbar();
    renderFormulaBar();
    renderStatusBar();
  }

  function renderAll() {
    renderBreadcrumb();
    renderToolbar();
    renderFormulaBar();
    renderGrid();
    renderLedgerTail();
    renderStatusBar();
  }

  function renderBreadcrumb() {
    if (!state.activeRel) {
      el.bcFolder.hidden = true;
      el.bcSlash.hidden = true;
      el.bcSheet.textContent = "No sheet";
      return;
    }
    state.activeFolder = findFolderForRel(state.activeRel);
    if (state.activeFolder) {
      el.bcFolder.textContent = state.activeFolder.name;
      el.bcFolder.hidden = false;
      el.bcSlash.hidden = false;
    } else {
      el.bcFolder.hidden = true;
      el.bcSlash.hidden = true;
    }
    el.bcSheet.textContent = state.activeTitle;
    // HIG: the top bar and window title always start with the app name: "roseCELL · <sheet>"
    const winTitle = state.activeRel && state.activeTitle ? "roseCELL · " + state.activeTitle : "roseCELL";
    const winTitleEl = document.querySelector(".rw-win-title");
    if (winTitleEl && winTitleEl.textContent !== winTitle) winTitleEl.textContent = winTitle;
    if (document.title !== winTitle) document.title = winTitle;
  }

  function colTypePillMeta(col) {
    const t = col.type || "text";
    if (t === "text") return { cls: "tp-text", chip: "Aa", label: "Text", pill: "Aa Text" };
    if (t === "tag") return { cls: "tp-tag", chip: "●", label: "Tag", pill: "● Tag" };
    if (t === "percent") return { cls: "tp-sec", chip: "%", label: "Percent", pill: "% Pct" };
    if (t === "check") return { cls: "tp-dec", chip: "☑", label: "Check", pill: "☑ Check" };
    if (t === "formula") return { cls: "tp-calc", chip: "fx", label: "Formula", pill: "fx Calc" };
    if (t === "currency") return { cls: "tp-num", chip: "$", label: "Currency", pill: "$ Cur" };
    if (t === "number" && col.unit) {
      const u = col.unit === "s" ? "Sec" : col.unit;
      const svg = col.unit === "s"
        ? '<svg width="10" height="10" viewBox="0 0 12 12" fill="none" style="vertical-align:-1px"><circle cx="6" cy="6.8" r="4" stroke="currentColor" stroke-width="1.3"/><path d="M6 4.5V6.8L7.6 7.8M4.5 1.5H7.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg> '
        : "";
      return { cls: "tp-sec", chip: u, label: "Number", pillHtml: svg + escHtml(u) };
    }
    const dec = SHT.decimalsOf(col.decimals);
    const pattern = dec === 0 ? "1" : (dec === 1 ? "1.0" : "1.2");
    return { cls: "tp-num", chip: pattern, label: "Number", pill: pattern + " Num" };
  }

  function renderToolbar() {
    if (!state.sheet) {
      el.statChip.hidden = true;
      return;
    }
    const b = selBounds();
    const types = new Set();
    for (let c = b.c0; c <= Math.min(b.c1, state.sheet.cols.length - 1); c++) {
      types.add(state.sheet.cols[c].type || "text");
    }
    if (types.size > 1) {
      el.typeBtnChip.className = "type-chip-mini tp-text";
      el.typeBtnChip.textContent = "—";
      el.typeBtnLabel.textContent = "Mixed";
    } else {
      const col = state.sheet.cols[Math.min(state.sel.c, state.sheet.cols.length - 1)];
      const m = colTypePillMeta(col);
      el.typeBtnChip.className = "type-chip-mini " + m.cls;
      el.typeBtnChip.textContent = m.chip;
      el.typeBtnLabel.textContent = m.label;
    }

    const activeCol = state.sheet.cols[Math.min(state.sel.c, state.sheet.cols.length - 1)];
    const effAlign = getEffectiveAlign(activeCol);
    el.btnAlign.setAttribute("data-tip", "Align (" + (activeCol.align || "auto") + ")");
    if (effAlign === "right") {
      el.alignIcon.innerHTML = '<path d="M2 3.5H12M5 7H12M3.5 10.5H12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>';
    } else if (effAlign === "center") {
      el.alignIcon.innerHTML = '<path d="M2 3.5H12M4 7H10M3 10.5H11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>';
    } else {
      el.alignIcon.innerHTML = '<path d="M2 3.5H12M2 7H9M2 10.5H10.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>';
    }

    renderStatChip();
  }

  function renderStatChip() {
    if (!state.sheet || !state.values) {
      el.statChip.hidden = true;
      return;
    }
    const b = selBounds();
    const isRange = b.r0 !== b.r1 || b.c0 !== b.c1;
    const nums = [];
    let filled = 0;
    let maxDec = 0;
    let allPercent = true;

    const rStart = isRange ? b.r0 : 1;
    const rEnd = isRange ? Math.min(b.r1, state.sheet.rows.length) : state.sheet.rows.length;
    const cStart = Math.min(b.c0, state.sheet.cols.length - 1);
    const cEnd = isRange ? Math.min(b.c1, state.sheet.cols.length - 1) : cStart;

    for (let r = rStart; r <= rEnd; r++) {
      for (let c = cStart; c <= cEnd; c++) {
        const col = state.sheet.cols[c];
        const raw = state.sheet.rows[r - 1] && state.sheet.rows[r - 1][c];
        if (String(raw == null ? "" : raw).trim() !== "") filled++;
        const v = state.values[r] && state.values[r][c];
        if (typeof v === "number" && isFinite(v)) {
          nums.push(v);
          const d = SHT.decimalsOf(col.decimals);
          if (d != null && d > maxDec) maxDec = d;
          else if (d == null && col.type !== "percent") maxDec = Math.max(maxDec, 2);
          if (col.type !== "percent") allPercent = false;
        }
      }
    }

    const prefix = isRange ? "" : SHT.colLetter(cStart) + " · ";
    if (nums.length >= 2) {
      const sum = nums.reduce((a, x) => a + x, 0);
      const avg = sum / nums.length;
      const fmt = (n) => (allPercent ? (n * 100).toFixed(maxDec) + "%" : n.toFixed(maxDec));
      el.statChip.innerHTML = "<span>" + prefix + "Σ <strong>" + fmt(sum) + '</strong></span><span class="stat-dot">·</span><span>avg <strong>' + fmt(avg) + "</strong></span>";
      el.statChip.hidden = false;
    } else if (filled > 0) {
      el.statChip.innerHTML = "<span>" + prefix + "<strong>" + filled + "</strong> filled</span>";
      el.statChip.hidden = false;
    } else {
      el.statChip.hidden = true;
    }
  }

  function getEffectiveAlign(col) {
    if (col.align && col.align !== "auto") return col.align;
    if (col.type === "check") return "center";
    if (col.type === "number" || col.type === "percent" || col.type === "formula" || col.type === "currency") return "right";
    return "left";
  }

  function refColorIdx(colLetters) {
    return SHT.colIndex(colLetters.toUpperCase()) % 5;
  }

  function highlightFormulaHtml(src) {
    if (!src || src.charAt(0) !== "=") return escHtml(src || "");
    let html = '<span class="fx-op">=</span>';
    const body = src.slice(1);
    let i = 0;
    while (i < body.length) {
      const ch = body.charAt(i);
      if (ch === '"') {
        let j = i + 1;
        while (j < body.length && body.charAt(j) !== '"') j++;
        if (j < body.length) j++;
        html += '<span class="fx-str">' + escHtml(body.slice(i, j)) + "</span>";
        i = j;
        continue;
      }
      const rm = /^(\$?[A-Za-z]{1,3}\$?\d{1,6}(?::\$?[A-Za-z]{1,3}\$?\d{1,6})?)(?![A-Za-z0-9_(])/.exec(body.slice(i));
      if (rm && (i === 0 || !/[A-Za-z0-9_.]/.test(body.charAt(i - 1)))) {
        const colL = rm[1].replace(/\$/g, "").match(/^[A-Za-z]+/)[0];
        html += '<span class="fx-ref fx-ref-' + refColorIdx(colL) + '">' + escHtml(rm[1]) + "</span>";
        i += rm[1].length;
        continue;
      }
      const fnm = /^([A-Za-z_][A-Za-z0-9_]*)(?=\s*\()/.exec(body.slice(i));
      if (fnm) {
        html += '<span class="fx-fn">' + escHtml(fnm[1]) + "</span>";
        i += fnm[1].length;
        continue;
      }
      const nm = /^(\d+(\.\d*)?|\.\d+)%?/.exec(body.slice(i));
      if (nm) {
        html += '<span class="fx-num">' + escHtml(nm[0]) + "</span>";
        i += nm[0].length;
        continue;
      }
      if ("+-*/^&(),=<>".indexOf(ch) >= 0) {
        html += '<span class="fx-op">' + escHtml(ch) + "</span>";
        i++;
        continue;
      }
      html += escHtml(ch);
      i++;
    }
    return html;
  }

  function extractFormulaRefs(src) {
    const out = [];
    if (!src || src.charAt(0) !== "=") return out;
    const re = /\$?([A-Za-z]{1,3})\$?(\d{1,6})(?::\$?([A-Za-z]{1,3})\$?(\d{1,6}))?(?![A-Za-z0-9_(])/g;
    let m;
    while ((m = re.exec(src.slice(1)))) {
      const c1 = SHT.colIndex(m[1].toUpperCase());
      const r1 = parseInt(m[2], 10);
      const color = c1 % 5;
      if (m[3]) {
        const c2 = SHT.colIndex(m[3].toUpperCase());
        const r2 = parseInt(m[4], 10);
        for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
          for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) out.push({ r: r, c: c, color: color });
        }
      } else {
        out.push({ r: r1, c: c1, color: color });
      }
    }
    return out;
  }

  function renderFormulaBar(liveDraft) {
    if (!state.sheet) {
      el.cellAddr.value = "";
      el.fxInput.value = "";
      el.fxHighlight.innerHTML = "";
      el.fxPreview.hidden = true;
      return;
    }
    const b = selBounds();
    const isRange = b.r0 !== b.r1 || b.c0 !== b.c1;
    el.cellAddr.value = isRange ? addrOf(b.r0, b.c0) + ":" + addrOf(b.r1, b.c1) : addrOf(state.sel.r, state.sel.c);

    const ghost = isGhostPos(state.sel.r, state.sel.c);
    const raw = typeof liveDraft === "string"
      ? liveDraft
      : (ghost ? "" : String((state.sheet.rows[state.sel.r - 1] && state.sheet.rows[state.sel.r - 1][state.sel.c]) || ""));

    if (document.activeElement !== el.fxInput) {
      el.fxInput.value = raw;
    }
    const isFormula = raw.charAt(0) === "=";
    el.fxInput.classList.toggle("plain-mode", !isFormula);
    el.fxHighlight.innerHTML = isFormula ? highlightFormulaHtml(raw) : "";

    if (!raw.trim()) {
      el.fxPreview.hidden = true;
    } else if (isFormula && !ghost) {
      const temp = SHT.clone(state.sheet);
      temp.rows[state.sel.r - 1][state.sel.c] = raw;
      const vals = evaluateVoss(temp);
      const v = vals[state.sel.r] && vals[state.sel.r][state.sel.c];
      const col = state.sheet.cols[state.sel.c];
      if (SHT.isErr(v)) {
        el.fxPreview.textContent = "→ #ERR";
        el.fxPreview.className = "fx-preview is-err";
        el.fxPreview.setAttribute("data-tip", SHT.errorDetail(v.error));
      } else {
        el.fxPreview.textContent = "→ " + SHT.formatValue(v, col.type, col.decimals, col.unit);
        el.fxPreview.className = "fx-preview";
        el.fxPreview.setAttribute("data-tip", "");
      }
      el.fxPreview.hidden = false;
    } else {
      el.fxPreview.hidden = true;
    }
  }

  function getCellTints() {
    if (!state.sheet || !state.sheet.meta || !state.sheet.meta.tints) return {};
    try { return JSON.parse(state.sheet.meta.tints); } catch (e) { return {}; }
  }

  function setCellTint(r, c, tint) {
    if (!state.sheet.meta) state.sheet.meta = {};
    const map = getCellTints();
    const key = r + ":" + c;
    if (tint) map[key] = tint;
    else delete map[key];
    if (Object.keys(map).length) state.sheet.meta.tints = JSON.stringify(map);
    else delete state.sheet.meta.tints;
  }

  function getColTags(col) {
    if (!Array.isArray(col.tags)) col.tags = [];
    return col.tags;
  }

  function findOrCreateTag(col, label, glyph) {
    const tags = getColTags(col);
    const clean = label.trim();
    if (!clean) return null;
    let found = tags.find((t) => t.label.toLowerCase() === clean.toLowerCase());
    if (found) return found;
    const used = new Set(tags.map((t) => t.pigment));
    const pick = TAG_PIGMENTS.find((p) => !used.has(p)) || TAG_PIGMENTS[tags.length % TAG_PIGMENTS.length];
    found = { label: clean, pigment: pick, glyph: glyph || "" };
    tags.push(found);
    return found;
  }

  function renderGrid() {
    if (!state.sheet) return;
    const sheet = state.sheet;
    const nc = sheet.cols.length;
    const nr = sheet.rows.length;
    const b = selBounds();
    const tints = getCellTints();
    const activeRefs = state.editing && String(el.fxInput.value).charAt(0) === "="
      ? extractFormulaRefs(el.fxInput.value)
      : [];
    const refMap = {};
    activeRefs.forEach((x) => { refMap[x.r + ":" + x.c] = x.color; });

    const table = el.ledgerTable;
    table.innerHTML = "";

    const cg = document.createElement("colgroup");
    const cRail = document.createElement("col");
    cRail.style.width = "38px";
    cg.appendChild(cRail);
    sheet.cols.forEach((col) => {
      const cEl = document.createElement("col");
      cEl.style.width = Math.max(72, col.width || 136) + "px";
      cg.appendChild(cEl);
    });
    const cGhost = document.createElement("col");
    cGhost.style.width = "112px";
    cg.appendChild(cGhost);
    table.appendChild(cg);

    const thead = document.createElement("thead");
    const htr = document.createElement("tr");

    const corner = document.createElement("th");
    corner.className = "corner-th";
    corner.setAttribute("data-tip", "Select all");
    corner.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none">' +
      '<rect x="2" y="2" width="3" height="3" rx="0.8" fill="#B4A895"/>' +
      '<rect x="7" y="2" width="3" height="3" rx="0.8" fill="#B4A895"/>' +
      '<rect x="2" y="7" width="3" height="3" rx="0.8" fill="#B4A895"/>' +
      '<rect x="7" y="7" width="3" height="3" rx="0.8" fill="#E4683F"/>' +
      '</svg>';
    corner.addEventListener("click", () => selectRange(1, 0, nr, nc - 1));
    htr.appendChild(corner);

    sheet.cols.forEach((col, c) => {
      const th = document.createElement("th");
      if (c >= b.c0 && c <= b.c1 && state.sel.c < nc) th.classList.add("active-col");
      const pm = colTypePillMeta(col);
      th.dataset.col = String(c);
      th.innerHTML =
        '<div class="th-inner">' +
        '<div class="th-top">' +
        '<span class="col-letter">' + SHT.colLetter(c) + '</span>' +
        '<button type="button" class="type-pill ' + pm.cls + '" data-tip="Change column type">' + (pm.pillHtml || escHtml(pm.pill)) + '</button>' +
        '</div>' +
        '<span class="col-title">' + escHtml(col.name) + '</span>' +
        '</div>' +
        '<div class="col-resizer" data-resize-col="' + c + '"></div>';

      th.querySelector(".type-pill").addEventListener("click", (e) => {
        e.stopPropagation();
        selectRange(1, c, 1, c);
        openTypePopover(e.currentTarget.getBoundingClientRect());
      });
      th.addEventListener("click", (e) => {
        if (e.target.closest(".type-pill") || e.target.closest(".col-resizer") || e.target.closest("input")) return;
        selectRange(1, c, nr, c);
      });
      th.addEventListener("dblclick", (e) => {
        if (e.target.closest(".type-pill") || e.target.closest(".col-resizer")) return;
        startInlineColRename(th, c);
      });
      th.addEventListener("contextmenu", (e) => {
        if (isEditableTarget(e.target)) return;
        e.preventDefault();
        openColMenu(c, e.clientX, e.clientY);
      });
      if ((col.note || "").trim()) {
        th.classList.add("has-note");
        const mark = document.createElement("span");
        mark.className = "col-note-mark";
        mark.setAttribute("aria-hidden", "true");
        th.appendChild(mark);
        th.setAttribute("data-tip", "Column note: " + col.note.trim());
      }

      const resizer = th.querySelector(".col-resizer");
      resizer.addEventListener("mousedown", (e) => startColResize(e, c));
      resizer.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        autoFitColumn(c);
      });
      htr.appendChild(th);
    });

    const gth = document.createElement("th");
    gth.className = "ghost-col";
    gth.setAttribute("data-tip", "Click to add column " + SHT.colLetter(nc));
    gth.innerHTML = '<div class="ghost-col-inner"><span class="ghost-plus-circle">+</span><span class="ghost-col-letter">' + SHT.colLetter(nc) + '</span></div>';
    gth.addEventListener("click", () => materializeGhostColumn(null, true));
    htr.appendChild(gth);
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    const shownRows = visibleRowNumbers();
    for (const r of shownRows) {
      const tr = document.createElement("tr");
      const rth = document.createElement("td");
      rth.className = "row-num" + (r >= b.r0 && r <= b.r1 && state.sel.r <= nr ? " active-row" : "");
      rth.textContent = String(r);
      rth.addEventListener("click", () => selectRange(r, 0, r, nc - 1));
      rth.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openRowMenu(r, e.clientX, e.clientY);
      });
      tr.appendChild(rth);

      for (let c = 0; c < nc; c++) {
        const col = sheet.cols[c];
        const raw = String((sheet.rows[r - 1] && sheet.rows[r - 1][c]) || "");
        const val = state.values[r] && state.values[r][c];
        const disp = state.display[r] && state.display[r][c];
        const td = document.createElement("td");
        td.dataset.r = String(r);
        td.dataset.c = String(c);

        if (col.type === "formula") td.classList.add("cell-calc");
        else if (col.type === "number" && col.unit) td.classList.add("cell-sec");
        else if (col.type === "number" || col.type === "percent" || col.type === "currency") td.classList.add("cell-num");
        else if (col.type === "check") td.classList.add("cell-check");
        else td.classList.add("cell-text");

        if (col.align && col.align !== "auto") td.classList.add("align-" + col.align);

        const tint = tints[r + ":" + c];
        if (tint) td.classList.add("tint-" + tint);

        const isAnchor = r === state.sel.r && c === state.sel.c;
        const inRange = !isGhostPos(state.sel.r, state.sel.c) && r >= b.r0 && r <= b.r1 && c >= b.c0 && c <= b.c1;
        if (inRange && (b.r0 !== b.r1 || b.c0 !== b.c1)) {
          td.classList.add("in-range");
          if (r === b.r0) td.classList.add("range-top");
          if (r === b.r1) td.classList.add("range-bottom");
          if (c === b.c0) td.classList.add("range-left");
          if (c === b.c1) td.classList.add("range-right");
        }
        if (isAnchor) td.classList.add("selected-cell");

        const rhl = refMap[r + ":" + c];
        if (rhl !== undefined) td.classList.add("ref-hl-" + rhl);

        const isEditingThis = state.editing && state.editing.r === r && state.editing.c === c && !state.editing.fromFx;
        if (isEditingThis) {
          td.classList.add("editing");
          const inp = document.createElement("input");
          inp.type = "text";
          inp.className = "cell-editor" + (col.type === "number" || col.type === "percent" || col.type === "formula" ? " is-mono" : "");
          inp.value = state.editing.draft != null ? state.editing.draft : raw;
          inp.spellcheck = col.type === "text";
          td.appendChild(inp);
          bindInlineEditor(inp, td, r, c);
        } else if (SHT.isErr(val)) {
          const badge = document.createElement("span");
          badge.className = "err-badge";
          badge.textContent = "#ERR";
          badge.setAttribute("data-tip", SHT.errorDetail(val.error) + " (" + val.error + ")");
          td.appendChild(badge);
        } else if (col.type === "check") {
          const checked = SHT.parseCheck(raw) === true;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "voss-check" + (checked ? " checked" : "");
          btn.setAttribute("aria-checked", String(checked));
          btn.innerHTML = checked ? '<svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M2 5.2L4.2 7.4L8.2 2.8" stroke="#FDFBF5" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' : "";
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            selectRange(r, c, r, c);
            toggleCheckCell(r, c);
          });
          td.appendChild(btn);
        } else if (col.type === "tag" && raw.trim()) {
          const tag = findOrCreateTag(col, raw);
          if (tag) {
            const pill = document.createElement("span");
            pill.className = "tag-pill tag-" + tag.pigment;
            pill.textContent = (tag.glyph ? tag.glyph + " " : "") + tag.label;
            td.appendChild(pill);
          }
        } else {
          if ((col.type === "number" || col.type === "percent") && raw.trim() && raw.charAt(0) !== "=" && typeof val !== "number") {
            td.classList.add("cell-mismatch");
            td.setAttribute("data-tip", "Doesn't match " + (col.type === "percent" ? "Percent" : "Number"));
          }
          td.textContent = disp || "";
        }

        if (!isEditingThis && r === b.r1 && c === b.c1 && !isGhostPos(state.sel.r, state.sel.c)) {
          const fh = document.createElement("div");
          fh.className = "fill-handle";
          fh.setAttribute("data-tip", "Drag to fill, double-click to fill down");
          fh.addEventListener("mousedown", (e) => startFillHandleDrag(e));
          fh.addEventListener("dblclick", (e) => {
            e.stopPropagation();
            doubleClickFillDown();
          });
          td.appendChild(fh);
        }

        td.addEventListener("mousedown", (e) => onCellMouseDown(e, r, c));
        td.addEventListener("dblclick", (e) => onCellDblClick(e, r, c));
        td.addEventListener("contextmenu", (e) => {
          if (isEditableTarget(e.target)) return;
          e.preventDefault();
          const bb = selBounds();
          const inside = r >= bb.r0 && r <= bb.r1 && c >= bb.c0 && c <= bb.c1;
          if (!inside) selectRange(r, c, r, c);
          openCellMenu(r, c, e.clientX, e.clientY);
        });
        tr.appendChild(td);
      }

      const gtd = document.createElement("td");
      gtd.className = "ghost-cell" + (state.sel.r === r && state.sel.c === nc ? " ghost-selected" : "");
      gtd.textContent = "add here";
      gtd.addEventListener("click", () => materializeGhostColumn(r, false));
      tr.appendChild(gtd);
      tbody.appendChild(tr);
    }

    const gtr = document.createElement("tr");
    gtr.className = "ghost-row";
    const grn = document.createElement("td");
    grn.className = "row-num";
    grn.textContent = "+";
    grn.addEventListener("click", () => materializeGhostRow(0));
    gtr.appendChild(grn);

    for (let c = 0; c < nc; c++) {
      const col = sheet.cols[c];
      const td = document.createElement("td");
      if (state.sel.r === nr + 1 && state.sel.c === c) td.classList.add("ghost-selected");
      const eff = getEffectiveAlign(col);
      if (eff === "right") td.classList.add("align-right");
      else if (eff === "center") td.classList.add("align-center");
      td.textContent = c === 0 ? "+ add here" : "add here";
      td.addEventListener("click", () => materializeGhostRow(c));
      gtr.appendChild(td);
    }
    const gCorner = document.createElement("td");
    gCorner.className = "ghost-corner";
    gtr.appendChild(gCorner);
    tbody.appendChild(gtr);

    table.appendChild(tbody);

    if (state.editing && !state.editing.fromFx) {
      const inp = table.querySelector(".cell-editor");
      if (inp) {
        inp.focus();
        if (state.editing.selectAll) inp.select();
        else inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
  }

  function renderLedgerTail() {
    if (!state.sheet) {
      el.ledgerTail.hidden = true;
      return;
    }
    el.ledgerTail.hidden = false;
    el.ledgerTail.textContent = state.isBlankHint
      ? "Type anywhere or click a column pill to set its type"
      : "Click any ghost cell to grow the ledger · Tab moves right · Enter moves down";
  }

  function renderStatusBar() {
    if (!state.sheet) {
      el.statusLeft.innerHTML = "<strong>0 rows × 0 cols</strong>";
      el.statusSel.innerHTML = "";
      return;
    }
    const nr = state.sheet.rows.length;
    const nc = state.sheet.cols.length;
    const folderLabel = state.activeFolder ? state.activeFolder.name : "Unfiled";
    el.statusLeft.innerHTML = "<strong>" + nr + " rows × " + nc + " cols</strong> · " + escHtml(folderLabel);

    const b = selBounds();
    const isRange = b.r0 !== b.r1 || b.c0 !== b.c1;
    if (isRange) {
      const cnt = (b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1);
      el.statusSel.innerHTML = 'Selected: <span class="status-addr">' + addrOf(b.r0, b.c0) + ":" + addrOf(b.r1, b.c1) + "</span> · " + cnt + " cells";
    } else if (isGhostPos(state.sel.r, state.sel.c)) {
      el.statusSel.innerHTML = 'Selected: <span class="status-addr">' + addrOf(state.sel.r, state.sel.c) + "</span> (add here)";
    } else {
      const col = state.sheet.cols[state.sel.c];
      const raw = String((state.sheet.rows[state.sel.r - 1] && state.sheet.rows[state.sel.r - 1][state.sel.c]) || "");
      let tLabel = col.type || "text";
      if (raw.charAt(0) === "=") tLabel = "formula";
      else if (col.type === "number" && col.unit) tLabel = "number · " + col.unit;
      el.statusSel.innerHTML = 'Selected: <span class="status-addr">' + addrOf(state.sel.r, state.sel.c) + "</span> (" + escHtml(tLabel) + ")";
    }
    el.btnZoom.textContent = ZOOM_STEPS[state.zoomIdx] + "%";
  }

  function materializeGhostColumn(editRow, renameHeader, seedChar) {
    if (!state.sheet) return;
    pushUndo("Add column");
    const nc = state.sheet.cols.length;
    SHT.insertCol(state.sheet, nc);
    state.sheet.cols[nc].name = "Column " + SHT.colLetter(nc);
    state.sheet.cols[nc].type = "text";
    state.sheet.cols[nc].width = 136;
    state.isBlankHint = false;
    recompute();
    if (renameHeader) {
      state.sel = { r: 1, c: nc, r2: 1, c2: nc };
      renderAll();
      scheduleSave();
      const th = el.ledgerTable.querySelector('thead th[data-col="' + nc + '"]');
      if (th) startInlineColRename(th, nc);
    } else {
      const r = editRow || 1;
      state.sel = { r: r, c: nc, r2: r, c2: nc };
      startEditCell(r, nc, { seed: seedChar != null ? seedChar : "", inferType: true, materialized: true });
    }
  }

  function materializeGhostRow(editCol, seedChar) {
    if (!state.sheet) return;
    pushUndo("Add row");
    const nr = state.sheet.rows.length;
    SHT.insertRow(state.sheet, nr);
    const r = nr + 1;
    const c = Math.min(editCol || 0, state.sheet.cols.length - 1);
    state.sel = { r: r, c: c, r2: r, c2: c };
    state.isBlankHint = false;
    recompute();
    startEditCell(r, c, { seed: seedChar != null ? seedChar : "", materialized: true });
  }

  function selectRange(r0, c0, r1, c1) {
    if (state.editing) commitEdit();
    state.sel = { r: r0, c: c0, r2: r1, c2: c1 };
    renderToolbar();
    renderFormulaBar();
    renderGrid();
    renderStatusBar();
  }

  function onCellMouseDown(e, r, c) {
    if (e.button !== 0) return;
    if (state.editing && isFormulaPointReady()) {
      e.preventDefault();
      insertRefInFormula(addrOf(r, c));
      return;
    }
    if (state.editing) commitEdit();
    closeAllPopovers();
    if (e.shiftKey) {
      state.sel.r2 = r;
      state.sel.c2 = c;
    } else {
      state.sel = { r: r, c: c, r2: r, c2: c };
    }
    renderToolbar();
    renderFormulaBar();
    renderGrid();
    renderStatusBar();
    el.gridWrap.focus({ preventScroll: true });

    const onMove = (me) => {
      const td = me.target.closest("td[data-r][data-c]");
      if (!td) return;
      const rr = parseInt(td.dataset.r, 10);
      const cc = parseInt(td.dataset.c, 10);
      if (rr !== state.sel.r2 || cc !== state.sel.c2) {
        state.sel.r2 = rr;
        state.sel.c2 = cc;
        renderToolbar();
        renderFormulaBar();
        renderGrid();
        renderStatusBar();
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  function onCellDblClick(e, r, c) {
    if (!state.sheet) return;
    const col = state.sheet.cols[c];
    if (col.type === "check") { toggleCheckCell(r, c); return; }
    if (col.type === "tag") { openTagPicker(r, c, e.currentTarget.getBoundingClientRect()); return; }
    startEditCell(r, c, { selectAll: false });
  }

  function startEditCell(r, c, opts) {
    if (!state.sheet || isGhostPos(r, c)) return;
    const col = state.sheet.cols[c];
    if (col.type === "tag") {
      const td = el.ledgerTable.querySelector('td[data-r="' + r + '"][data-c="' + c + '"]');
      if (td) openTagPicker(r, c, td.getBoundingClientRect(), opts && opts.seed);
      return;
    }
    if (col.type === "check") { toggleCheckCell(r, c); return; }
    const raw = String((state.sheet.rows[r - 1] && state.sheet.rows[r - 1][c]) || "");
    const draft = opts && typeof opts.seed === "string" ? opts.seed : SHT.editText(raw, col.type);
    state.editing = {
      r: r,
      c: c,
      original: raw,
      draft: draft,
      selectAll: !!(opts && opts.selectAll),
      fromFx: !!(opts && opts.fromFx),
      inferType: !!(opts && opts.inferType),
      materialized: !!(opts && opts.materialized),
    };
    renderFormulaBar(draft);
    renderGrid();
  }

  function bindInlineEditor(inp, td, r, c) {
    inp.addEventListener("input", () => {
      if (!state.editing) return;
      state.editing.draft = inp.value;
      td.classList.remove("invalid-edit");
      el.cellTooltip.hidden = true;
      renderFormulaBar(inp.value);
    });
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        if (commitEdit()) moveSelection(e.shiftKey ? -1 : 1, 0);
      } else if (e.key === "Tab") {
        e.preventDefault();
        if (commitEdit()) moveSelection(0, e.shiftKey ? -1 : 1);
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancelEdit();
      }
    });
    inp.addEventListener("blur", () => {
      setTimeout(() => {
        if (state.editing && !state.editing.fromFx && document.activeElement !== el.fxInput) {
          commitEdit();
        }
      }, 60);
    });
  }

  function validateNumericEntry(col, val) {
    const t = val.trim();
    if (!t || t.charAt(0) === "=") return true;
    if (col.type === "number") {
      let s = t;
      if (col.unit && s.toLowerCase().endsWith(col.unit.toLowerCase())) {
        s = s.slice(0, -col.unit.length).trim();
      }
      return SHT.parseNumber(s) != null;
    }
    if (col.type === "percent") return SHT.parseNumber(t) != null;
    return true;
  }

  function showCellValidationError(r, c, msg) {
    const td = el.ledgerTable.querySelector('td[data-r="' + r + '"][data-c="' + c + '"]');
    if (!td) return;
    td.classList.add("invalid-edit");
    const rect = td.getBoundingClientRect();
    el.cellTooltip.textContent = msg;
    el.cellTooltip.hidden = false;
    el.cellTooltip.style.left = Math.round(rect.left) + "px";
    el.cellTooltip.style.top = Math.round(rect.bottom + 4) + "px";
  }

  function commitEdit() {
    if (!state.editing || !state.sheet) return true;
    const { r, c, original, draft, inferType, materialized } = state.editing;
    const col = state.sheet.cols[c];
    const val = String(draft == null ? "" : draft);

    if ((col.type === "number" || col.type === "percent") && !validateNumericEntry(col, val)) {
      showCellValidationError(r, c, "Numbers only");
      return false;
    }

    el.cellTooltip.hidden = true;
    state.editing = null;

    if (inferType && val.trim()) {
      const t = val.trim();
      if (t.charAt(0) === "=") { col.type = "formula"; col.decimals = 2; }
      else if (t.endsWith("%") && SHT.parseNumber(t) != null) { col.type = "percent"; col.decimals = 0; }
      else if (SHT.parseNumber(t) != null) { col.type = "number"; col.decimals = t.indexOf(".") >= 0 ? 2 : 0; }
    }

    const committed = SHT.commitValue(col.type, val, col.unit);
    if (committed !== original) {
      if (!materialized) pushUndo("Edit cell");
      state.sheet.rows[r - 1][c] = committed;
      state.isBlankHint = false;
      recompute();
      scheduleSave();
    }
    renderAll();
    el.gridWrap.focus({ preventScroll: true });
    return true;
  }

  function cancelEdit() {
    if (!state.editing) return;
    const wasMat = state.editing.materialized;
    state.editing = null;
    el.cellTooltip.hidden = true;
    if (wasMat && state.undoStack.length) { doUndo(); return; }
    renderAll();
    el.gridWrap.focus({ preventScroll: true });
  }

  function toggleCheckCell(r, c) {
    pushUndo("Toggle check");
    const cur = SHT.parseCheck(state.sheet.rows[r - 1][c]) === true;
    state.sheet.rows[r - 1][c] = cur ? "FALSE" : "TRUE";
    state.isBlankHint = false;
    recompute();
    renderAll();
    scheduleSave();
  }

  function moveSelection(dr, dc) {
    if (!state.sheet) return;
    const nr = state.sheet.rows.length;
    const nc = state.sheet.cols.length;
    let r = state.sel.r + dr;
    let c = state.sel.c + dc;
    if (dc > 0 && state.sel.c === nc) {
      c = 0;
      r = Math.min(nr + 1, state.sel.r + 1);
    } else {
      r = Math.max(1, Math.min(nr + 1, r));
      c = Math.max(0, Math.min(nc, c));
    }
    if (r === nr + 1 && c === nc) {
      if (dr !== 0) c = nc - 1;
      else r = nr;
    }
    state.sel = { r: r, c: c, r2: r, c2: c };
    renderToolbar();
    renderFormulaBar();
    renderGrid();
    renderStatusBar();
  }

  function isFormulaPointReady() {
    const inp = document.activeElement === el.fxInput ? el.fxInput : el.ledgerTable.querySelector(".cell-editor");
    if (!inp) return false;
    const v = inp.value;
    if (v.charAt(0) !== "=") return false;
    const before = v.slice(0, inp.selectionStart || v.length).trimEnd();
    return /[=(,+\-*/^&<>]$/.test(before);
  }

  function insertRefInFormula(refText) {
    const inp = document.activeElement === el.fxInput ? el.fxInput : el.ledgerTable.querySelector(".cell-editor");
    if (!inp) return;
    const s = inp.selectionStart || inp.value.length;
    const e = inp.selectionEnd || inp.value.length;
    inp.value = inp.value.slice(0, s) + refText + inp.value.slice(e);
    const pos = s + refText.length;
    inp.setSelectionRange(pos, pos);
    if (state.editing) state.editing.draft = inp.value;
    renderFormulaBar(inp.value);
    renderGrid();
    inp.focus();
  }

  el.fxInput.addEventListener("focus", () => {
    if (!state.sheet || isGhostPos(state.sel.r, state.sel.c)) return;
    if (!state.editing) {
      const raw = String((state.sheet.rows[state.sel.r - 1] && state.sheet.rows[state.sel.r - 1][state.sel.c]) || "");
      state.editing = { r: state.sel.r, c: state.sel.c, original: raw, draft: raw, fromFx: true };
    } else {
      state.editing.fromFx = true;
    }
  });
  el.fxInput.addEventListener("input", () => {
    if (!state.editing) return;
    state.editing.draft = el.fxInput.value;
    renderFormulaBar(el.fxInput.value);
    renderGrid();
  });
  el.fxInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (commitEdit()) moveSelection(1, 0);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelEdit();
      el.fxInput.blur();
    }
  });

  el.cellAddr.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const m = /^\s*([A-Za-z]{1,3})(\d{1,6})\s*$/.exec(el.cellAddr.value);
      if (m && state.sheet) {
        const c = Math.max(0, Math.min(state.sheet.cols.length - 1, SHT.colIndex(m[1].toUpperCase())));
        const r = Math.max(1, Math.min(state.sheet.rows.length, parseInt(m[2], 10)));
        selectRange(r, c, r, c);
        el.gridWrap.focus();
      } else {
        renderFormulaBar();
      }
    } else if (e.key === "Escape") {
      renderFormulaBar();
      el.gridWrap.focus();
    }
  });

  function startFillHandleDrag(e) {
    e.preventDefault();
    e.stopPropagation();
    const src = selBounds();
    let target = Object.assign({}, src);

    const onMove = (me) => {
      const td = me.target.closest("td[data-r][data-c]");
      if (!td) return;
      const rr = parseInt(td.dataset.r, 10);
      const cc = parseInt(td.dataset.c, 10);
      const dr = rr > src.r1 ? rr - src.r1 : 0;
      const dc = cc > src.c1 ? cc - src.c1 : 0;
      if (dr >= dc) target = { r0: src.r0, c0: src.c0, r1: Math.max(src.r1, rr), c1: src.c1 };
      else target = { r0: src.r0, c0: src.c0, r1: src.r1, c1: Math.max(src.c1, cc) };

      el.ledgerTable.querySelectorAll("td.fill-preview").forEach((x) => x.classList.remove("fill-preview"));
      for (let r = target.r0; r <= target.r1; r++) {
        for (let c = target.c0; c <= target.c1; c++) {
          const cell = el.ledgerTable.querySelector('td[data-r="' + r + '"][data-c="' + c + '"]');
          if (cell) cell.classList.add("fill-preview");
        }
      }
    };

    const onUp = (ue) => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      el.ledgerTable.querySelectorAll("td.fill-preview").forEach((x) => x.classList.remove("fill-preview"));
      if (target.r1 === src.r1 && target.c1 === src.c1) return;
      applyFill(src, target, ue.ctrlKey || ue.metaKey);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  function applyFill(src, target, toggleSeries) {
    pushUndo("Fill cells");
    const sheet = state.sheet;
    const vertical = target.r1 > src.r1;
    if (vertical) {
      const srcH = src.r1 - src.r0 + 1;
      for (let c = src.c0; c <= src.c1; c++) {
        const nums = [];
        for (let r = src.r0; r <= src.r1; r++) {
          const v = state.values[r] && state.values[r][c];
          if (typeof v === "number") nums.push(v);
        }
        let step = null;
        if (nums.length === srcH && srcH >= 2 && !toggleSeries) {
          const d = nums[1] - nums[0];
          if (nums.every((v, i) => i === 0 || Math.abs(v - nums[i - 1] - d) < 1e-9)) step = d;
        }
        for (let r = src.r1 + 1; r <= target.r1; r++) {
          if (step != null) {
            sheet.rows[r - 1][c] = String(parseFloat((nums[nums.length - 1] + step * (r - src.r1)).toPrecision(12)));
          } else {
            const sr = src.r0 + ((r - src.r0) % srcH);
            const raw = String(sheet.rows[sr - 1][c] || "");
            sheet.rows[r - 1][c] = raw.charAt(0) === "=" ? shiftRelativeFormula(raw, r - sr, 0) : raw;
          }
        }
      }
    } else {
      const srcW = src.c1 - src.c0 + 1;
      for (let r = src.r0; r <= src.r1; r++) {
        for (let c = src.c1 + 1; c <= target.c1; c++) {
          const sc = src.c0 + ((c - src.c0) % srcW);
          const raw = String(sheet.rows[r - 1][sc] || "");
          sheet.rows[r - 1][c] = raw.charAt(0) === "=" ? shiftRelativeFormula(raw, 0, c - sc) : raw;
        }
      }
    }
    state.sel = { r: target.r0, c: target.c0, r2: target.r1, c2: target.c1 };
    recompute();
    renderAll();
    scheduleSave();
  }

  function doubleClickFillDown() {
    if (!state.sheet) return;
    const src = selBounds();
    const refCol = src.c0 > 0 ? src.c0 - 1 : src.c1 + 1;
    if (refCol < 0 || refCol >= state.sheet.cols.length) return;
    let lastFilled = src.r1;
    for (let r = src.r1 + 1; r <= state.sheet.rows.length; r++) {
      if (String(state.sheet.rows[r - 1][refCol] || "").trim()) lastFilled = r;
    }
    if (lastFilled > src.r1) {
      applyFill(src, { r0: src.r0, c0: src.c0, r1: lastFilled, c1: src.c1 }, false);
    }
  }

  function startColResize(e, colIdx) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = state.sheet.cols[colIdx].width || 136;
    const onMove = (me) => {
      const nw = Math.max(72, Math.min(800, Math.round(startW + (me.clientX - startX))));
      state.sheet.cols[colIdx].width = nw;
      const colEl = el.ledgerTable.querySelectorAll("colgroup col")[colIdx + 1];
      if (colEl) colEl.style.width = nw + "px";
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      scheduleSave();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  function autoFitColumn(colIdx) {
    if (!state.sheet || !state.display) return;
    let maxLen = String(state.sheet.cols[colIdx].name || "").length + 4;
    for (let r = 1; r <= state.sheet.rows.length; r++) {
      const s = String((state.display[r] && state.display[r][colIdx]) || "");
      if (s.length > maxLen) maxLen = s.length;
    }
    state.sheet.cols[colIdx].width = Math.max(88, Math.min(360, maxLen * 8 + 34));
    renderGrid();
    scheduleSave();
  }

  function startInlineColRename(th, colIdx) {
    const titleSpan = th.querySelector(".col-title");
    if (!titleSpan) return;
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "col-rename-input";
    inp.value = state.sheet.cols[colIdx].name;
    inp.maxLength = 60;
    titleSpan.replaceWith(inp);
    inp.focus();
    inp.select();

    let done = false;
    function commit() {
      if (done) return;
      done = true;
      const v = inp.value.trim();
      if (v && v !== state.sheet.cols[colIdx].name) {
        pushUndo("Rename column");
        state.sheet.cols[colIdx].name = v;
        recompute();
        scheduleSave();
      }
      renderAll();
    }
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); commit(); }
      else if (e.key === "Escape") { done = true; renderAll(); }
    });
    inp.addEventListener("blur", commit);
  }

  function getDecimalsSample(colIdx) {
    const col = state.sheet.cols[colIdx];
    const selVal = !isGhostPos(state.sel.r, state.sel.c) && state.sel.c === colIdx
      ? state.values[state.sel.r][colIdx]
      : null;
    if (typeof selVal === "number" && isFinite(selVal)) return selVal;
    for (let r = 1; r <= state.sheet.rows.length; r++) {
      const v = state.values[r] && state.values[r][colIdx];
      if (typeof v === "number" && isFinite(v)) return v;
    }
    return col.type === "percent" ? 0.138 : 1.38;
  }

  function openTypePopover(anchorRect) {
    if (!state.sheet) return;
    closeAllPopovers();
    el.btnType.setAttribute("aria-expanded", "true");
    syncTypePopoverUI();
    positionPopover(el.typePopover, anchorRect, false);
  }

  function syncTypePopoverUI() {
    if (!state.sheet) return;
    const c = Math.min(state.sel.c, state.sheet.cols.length - 1);
    const col = state.sheet.cols[c];
    const curType = col.type || "text";

    el.typeGrid.querySelectorAll(".type-opt").forEach((btn) => {
      const isSel = btn.dataset.type === curType;
      btn.classList.toggle("selected", isSel);
      btn.querySelector(".type-check").textContent = isSel ? "✓" : "";
    });

    const decEnabled = curType === "number" || curType === "percent" || curType === "formula";
    el.decRow.classList.toggle("is-muted", !decEnabled);
    const dec = SHT.decimalsOf(col.decimals) != null ? SHT.decimalsOf(col.decimals) : (curType === "percent" ? 0 : 2);
    el.decVal.textContent = String(dec);
    el.decMinus.disabled = !decEnabled || dec <= 0;
    el.decPlus.disabled = !decEnabled || dec >= 6;
    const sample = getDecimalsSample(c);
    el.decPreview.textContent = SHT.formatValue(sample, curType === "text" ? "number" : curType, dec, col.unit);

    const unitEnabled = curType === "number" || curType === "formula";
    el.unitRow.classList.toggle("is-muted", !unitEnabled);
    el.unitInput.value = col.unit || "";
    el.unitChips.querySelectorAll(".unit-chip").forEach((chip) => {
      chip.classList.toggle("active", (col.unit || "") === chip.dataset.unit);
    });
  }

  function setActiveColsType(newType) {
    if (!state.sheet) return;
    const b = selBounds();
    pushUndo("Change column type");
    for (let c = b.c0; c <= Math.min(b.c1, state.sheet.cols.length - 1); c++) {
      const col = state.sheet.cols[c];
      const prevType = col.type || "text";
      if (newType === "percent" && prevType !== "percent") {
        for (let r = 0; r < state.sheet.rows.length; r++) {
          state.sheet.rows[r][c] = SHT.textToPercentRaw(state.sheet.rows[r][c]);
        }
      }
      col.type = newType;
      if (newType === "percent" && SHT.decimalsOf(col.decimals) == null) col.decimals = 0;
      else if (newType === "formula" && SHT.decimalsOf(col.decimals) == null) col.decimals = 2;
      else if (newType === "number" && (SHT.decimalsOf(col.decimals) == null || (prevType !== "number" && prevType !== "formula" && SHT.decimalsOf(col.decimals) === 0))) {
        const hasDec = state.sheet.rows.some((r) => String(r[c] || "").indexOf(".") >= 0);
        col.decimals = hasDec ? 2 : 0;
      }
      if (newType !== "number" && newType !== "formula") col.unit = "";
    }
    recompute();
    renderAll();
    syncTypePopoverUI();
    scheduleSave();
  }

  function stepActiveColsDecimals(delta) {
    if (!state.sheet) return;
    const b = selBounds();
    const first = state.sheet.cols[Math.min(b.c0, state.sheet.cols.length - 1)];
    const cur = SHT.decimalsOf(first.decimals) != null ? SHT.decimalsOf(first.decimals) : (first.type === "percent" ? 0 : 2);
    const next = Math.max(0, Math.min(6, cur + delta));
    if (next === cur) return;
    pushUndo("Change decimals");
    for (let c = b.c0; c <= Math.min(b.c1, state.sheet.cols.length - 1); c++) {
      state.sheet.cols[c].decimals = next;
    }
    recompute();
    renderAll();
    syncTypePopoverUI();
    scheduleSave();
  }

  function setActiveColsUnit(unitVal) {
    if (!state.sheet) return;
    const clean = String(unitVal || "").trim().slice(0, 4);
    const b = selBounds();
    pushUndo("Change unit");
    for (let c = b.c0; c <= Math.min(b.c1, state.sheet.cols.length - 1); c++) {
      state.sheet.cols[c].unit = clean;
    }
    recompute();
    renderAll();
    syncTypePopoverUI();
    scheduleSave();
  }

  function openTagPicker(r, c, anchorRect, initialFilter) {
    closeAllPopovers();
    const col = state.sheet.cols[c];
    let selectedGlyph = "";
    el.tagFilterInput.value = initialFilter || "";

    el.tagGlyphRow.querySelectorAll(".glyph-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.glyph === "");
      btn.onclick = () => {
        selectedGlyph = btn.dataset.glyph;
        el.tagGlyphRow.querySelectorAll(".glyph-btn").forEach((b) => b.classList.toggle("active", b === btn));
      };
    });

    function renderList() {
      const q = el.tagFilterInput.value.trim().toLowerCase();
      el.tagList.innerHTML = "";
      const tags = getColTags(col).filter((t) => !q || t.label.toLowerCase().includes(q));
      tags.forEach((t) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "tag-pick-btn";
        b.innerHTML = '<span class="tag-pill tag-' + t.pigment + '">' + escHtml((t.glyph ? t.glyph + " " : "") + t.label) + "</span>";
        b.addEventListener("click", () => applyTag(t.label));
        el.tagList.appendChild(b);
      });
      if (q && !tags.some((t) => t.label.toLowerCase() === q)) {
        const createBtn = document.createElement("button");
        createBtn.type = "button";
        createBtn.className = "ctx-row";
        createBtn.innerHTML = '<span class="ctx-l">Create "<strong>' + escHtml(el.tagFilterInput.value.trim()) + '</strong>"</span><span class="ctx-kbd">↵</span>';
        createBtn.addEventListener("click", () => applyTag(el.tagFilterInput.value.trim(), selectedGlyph));
        el.tagList.appendChild(createBtn);
      }
    }

    function applyTag(label, glyph) {
      pushUndo("Set tag");
      if (label) findOrCreateTag(col, label, glyph);
      state.sheet.rows[r - 1][c] = label;
      state.isBlankHint = false;
      closeAllPopovers();
      recompute();
      renderAll();
      scheduleSave();
      el.gridWrap.focus();
    }

    el.tagFilterInput.oninput = renderList;
    el.tagFilterInput.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const val = el.tagFilterInput.value.trim();
        if (val) applyTag(val, selectedGlyph);
      } else if (e.key === "Escape") {
        closeAllPopovers();
        el.gridWrap.focus();
      }
    };
    el.tagClearBtn.onclick = () => applyTag("");

    renderList();
    positionPopover(el.tagPopover, anchorRect, false);
    el.tagFilterInput.focus();
  }

  const ICONS = {
    rename: '<svg width="13" height="13" viewBox="0 0 14 14" fill="none"><path d="M9.8 2.2L11.8 4.2L4.6 11.4L2 12L2.6 9.4L9.8 2.2Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    folder: '<svg width="13" height="13" viewBox="0 0 14 14" fill="none"><path d="M1.5 3.5C1.5 2.8 2 2.3 2.7 2.3H5.4L6.6 3.6H11.3C12 3.6 12.5 4.1 12.5 4.8V10.5C12.5 11.2 12 11.7 11.3 11.7H2.7C2 11.7 1.5 11.2 1.5 10.5V3.5Z" stroke="currentColor" stroke-width="1.25"/></svg>',
    dup: '<svg width="13" height="13" viewBox="0 0 14 14" fill="none"><rect x="4.5" y="4.5" width="7.5" height="7.5" rx="1.5" stroke="currentColor" stroke-width="1.25"/><path d="M9.5 4.5V3C9.5 2.4 9 2 8.4 2H3C2.4 2 2 2.4 2 3V8.4C2 9 2.4 9.5 3 9.5H4.5" stroke="currentColor" stroke-width="1.25"/></svg>',
    del: '<svg width="13" height="13" viewBox="0 0 14 14" fill="none"><path d="M2.5 4H11.5M5 4V2.8C5 2.4 5.3 2 5.8 2H8.2C8.7 2 9 2.4 9 2.8V4M4 4L4.6 11.3C4.6 11.7 5 12 5.4 12H8.6C9 12 9.4 11.7 9.4 11.3L10 4" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    exp: '<svg width="13" height="13" viewBox="0 0 12 12" fill="none"><path d="M6 2V8M6 8L3.7 5.8M6 8L8.3 5.8M2 10H10" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    plus: '<svg width="13" height="13" viewBox="0 0 14 14" fill="none"><path d="M7 3V11M3 7H11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  };

  const MENU_ICON = {
    "Rename": "rename", "Rename column": "rename", "Move to folder": "folder", "Duplicate": "copy", "Duplicate row": "copy",
    "Export .csv": "export", "Export CSV": "export", "Delete": "trash", "Delete column": "trash", "Delete row": "trash", "Delete folder": "trash",
    "New sheet here": "plus", "New sheet": "plus", "New folder": "folder-plus", "Column type": "type", "Sort A → Z": "sort-asc", "Sort Z → A": "sort-desc",
    "Insert column left": "col-left", "Insert column right": "col-right", "Insert row above": "row-up", "Insert row below": "row-down",
    "Column note…": "note", "Move column left": "arrow-left", "Move column right": "arrow-right", "Move row up": "arrow-up", "Move row down": "arrow-down",
    "Cut": "cut", "Copy": "copy", "Paste": "paste", "Clear cells": "clear", "Sheet notes": "note", "Hide sheet notes": "note",
    "Filter rows": "filter", "Keyboard shortcuts": "keyboard", "Show sheets": "rail", "Hide sheets": "rail", "Duplicate sheet": "copy",
    "Top level": "folder", "Clear sort": "clear", "Clear filter": "clear",
  };
  function menuIconFor(it) {
    if (it.rwIcon) return it.rwIcon;
    if (it.checked) return "save";
    return MENU_ICON[it.label] || (it.submenu ? "chevron" : "edit");
  }
  function fillMenuRow(btn, it) {
    const l = document.createElement("span");
    l.className = "ctx-l";
    const ic = window.RW ? RW.icon(menuIconFor(it), "rw-ic ctx-ic") : document.createElement("span");
    l.appendChild(ic);
    const t = document.createElement("span");
    t.textContent = it.label;
    l.appendChild(t);
    btn.appendChild(l);
    if (it.submenu) {
      const c = window.RW ? RW.icon("chevron", "rw-ic ctx-chev") : document.createElement("span");
      btn.appendChild(c);
    } else if (it.checked) {
      const c = document.createElement("span");
      c.className = "type-check";
      c.textContent = "✓";
      btn.appendChild(c);
    } else if (it.kbd) {
      const k = document.createElement("span");
      k.className = "ctx-kbd";
      k.textContent = it.kbd;
      btn.appendChild(k);
    }
  }
  function tidyDividers(menu) {
    let prev = null;
    Array.from(menu.children).forEach((c) => {
      if (c.classList.contains("ctx-div")) {
        if (!prev) c.remove();
        else prev = c;
        return;
      }
      prev = c;
    });
    if (prev && prev.classList.contains("ctx-div")) prev.remove();
  }
  let menuOwner = null;
  function showContextMenu(items, x, y, targetEl, alignRight) {
    const owner = menuOwner;
    menuOwner = null;
    if (owner && !el.ctxMenu.hidden && el.ctxMenu.dataset.owner === owner) {
      closeAllPopovers();
      return;
    }
    closeAllPopovers();
    el.ctxMenu.dataset.owner = owner || "";
    if (owner && el[owner]) el[owner].setAttribute("aria-expanded", "true");
    if (targetEl) {
      targetEl.classList.add("rclick-target");
      state.ctxRowEl = targetEl;
    }
    el.ctxMenu.innerHTML = "";
    items.filter((it) => !it.hidden).forEach((it) => {
      if (it.div) {
        const d = document.createElement("div");
        d.className = "ctx-div";
        el.ctxMenu.appendChild(d);
        return;
      }
      if (it.customEl) {
        el.ctxMenu.appendChild(it.customEl);
        return;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("role", "menuitem");
      btn.className = "ctx-row" + (it.danger ? " danger" : "");
      fillMenuRow(btn, it);
      if (it.submenu) {
        btn.addEventListener("mouseenter", () => openSubmenu(it.submenu, btn.getBoundingClientRect()));
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          openSubmenu(it.submenu, btn.getBoundingClientRect());
        });
      } else {
        btn.addEventListener("mouseenter", () => { el.ctxSubmenu.hidden = true; });
        btn.addEventListener("click", () => {
          closeAllPopovers();
          if (it.action) it.action();
        });
      }
      el.ctxMenu.appendChild(btn);
    });
    tidyDividers(el.ctxMenu);
    if (alignRight) {
      el.ctxMenu.hidden = false;
      const pw = el.ctxMenu.offsetWidth || 224;
      positionAtPoint(el.ctxMenu, x - pw, y);
    } else {
      positionAtPoint(el.ctxMenu, x, y);
    }
  }

  function openSubmenu(items, parentRect) {
    el.ctxSubmenu.innerHTML = "";
    items.filter((it) => !it.hidden).forEach((it) => {
      if (it.div) {
        const d = document.createElement("div");
        d.className = "ctx-div";
        el.ctxSubmenu.appendChild(d);
        return;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("role", "menuitem");
      btn.className = "ctx-row";
      fillMenuRow(btn, it);
      btn.addEventListener("click", () => {
        closeAllPopovers();
        if (it.action) it.action();
      });
      el.ctxSubmenu.appendChild(btn);
    });
    tidyDividers(el.ctxSubmenu);
    el.ctxSubmenu.hidden = false;
    const sw = el.ctxSubmenu.offsetWidth || 186;
    const sh = el.ctxSubmenu.offsetHeight || 120;
    let left = parentRect.right + 4;
    if (left + sw > window.innerWidth - 8) left = parentRect.left - sw - 4;
    let top = parentRect.top - 6;
    if (top + sh > window.innerHeight - 8) top = window.innerHeight - sh - 8;
    el.ctxSubmenu.style.left = Math.round(Math.max(8, left)) + "px";
    el.ctxSubmenu.style.top = Math.round(Math.max(8, top)) + "px";
  }

  function openSheetMenu(sheetItem, rowEl, x, y, alignRight) {
    const curFolder = findFolderForRel(sheetItem.rel);
    const moveItems = [];
    state.tree.folders.forEach((f) => {
      if (curFolder && curFolder.rel === f.rel) return;
      moveItems.push({
        label: f.name,
        icon: folderSvg(f.tab),
        action: () => moveSheetToFolder(sheetItem.rel, f.rel, f.name),
      });
    });
    if (curFolder) {
      if (moveItems.length) moveItems.push({ div: true });
      moveItems.push({
        label: "Top level",
        action: () => moveSheetToFolder(sheetItem.rel, "", "Unfiled"),
      });
    }
    const canMove = moveItems.length > 0;

    showContextMenu([
      { label: "Rename", icon: ICONS.rename, kbd: "F2", action: () => startInlineSheetRename(rowEl, sheetItem) },
      { label: "Move to folder", icon: ICONS.folder, submenu: moveItems, hidden: !canMove },
      { label: "Duplicate", icon: ICONS.dup, kbd: "Ctrl+D", action: () => duplicateSheetByRel(sheetItem.rel) },
      { label: "Export .csv", icon: ICONS.exp, action: async () => { if (state.activeRel !== sheetItem.rel) await openSheet(sheetItem.rel); exportActiveCsv(); } },
      { div: true },
      { label: "Delete", icon: ICONS.del, kbd: "⌫", danger: true, action: () => deleteSheetByRel(sheetItem) },
    ], x, y, rowEl, alignRight);
  }

  function openFolderMenu(folder, rowEl, x, y, alignRight) {
    const tabRow = document.createElement("div");
    tabRow.className = "ctx-tab-row";
    tabRow.innerHTML = '<span>Tab color</span><div class="ctx-tab-dots"></div>';
    const dots = tabRow.querySelector(".ctx-tab-dots");
    ["marigold", "sage", "periwinkle"].forEach((t) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tab-dot-btn" + (folder.tab === t ? " active" : "");
      b.style.background = TAB_HEX[t];
      b.setAttribute("data-tip", t);
      b.addEventListener("click", async () => {
        closeAllPopovers();
        folder.tab = t;
        renderSidebar();
        await apiPost("/api/folder/meta", { c: state.cid, rel: folder.rel, tab: t });
      });
      dots.appendChild(b);
    });

    showContextMenu([
      { label: "New sheet here", icon: ICONS.plus, action: () => createNewSheet(folder.rel) },
      { label: "Rename", icon: ICONS.rename, kbd: "F2", action: () => startInlineFolderRename(rowEl, folder) },
      { customEl: tabRow },
      { div: true },
      { label: "Delete folder", icon: ICONS.del, kbd: "⌫", danger: true, action: () => deleteFolderFlow(folder) },
    ], x, y, rowEl, alignRight);
  }

  function openColMenu(c, x, y) {
    if (!state.sheet) return;
    const col = state.sheet.cols[c];
    const types = [
      { id: "text", label: "Text" },
      { id: "number", label: "Number" },
      { id: "currency", label: "Currency" },
      { id: "percent", label: "Percent" },
      { id: "tag", label: "Tag" },
      { id: "check", label: "Check" },
      { id: "formula", label: "Formula" },
    ];
    showContextMenu([
      { label: "Rename column", icon: ICONS.rename, action: () => {
        const th = el.ledgerTable.querySelector('thead th[data-col="' + c + '"]');
        if (th) startInlineColRename(th, c);
      }},
      { label: "Column type", submenu: types.map((t) => ({
        label: t.label,
        checked: (col.type || "text") === t.id,
        action: () => { selectRange(1, c, 1, c); setActiveColsType(t.id); },
      })) },
      { label: "Sort A → Z", action: () => applySort(c, "asc") },
      { label: "Sort Z → A", action: () => applySort(c, "desc") },
      { label: "Column note…", hidden: notesOff(), action: () => editColNote(c) },
      { div: true },
      { label: "Insert column left", action: () => insertColAt(c) },
      { label: "Insert column right", action: () => insertColAt(c + 1) },
      { label: "Move column left", hidden: c <= 0, action: () => moveColTo(c, c - 1) },
      { label: "Move column right", hidden: c >= state.sheet.cols.length - 1, action: () => moveColTo(c, c + 1) },
      { div: true },
      { label: "Delete column", icon: ICONS.del, danger: true, hidden: state.sheet.cols.length <= 1, action: () => deleteColAt(c) },
    ], x, y);
  }

  function openRowMenu(r, x, y) {
    if (!state.sheet) return;
    showContextMenu([
      { label: "Insert row above", action: () => insertRowAt(r - 1) },
      { label: "Insert row below", action: () => insertRowAt(r) },
      { label: "Duplicate row", icon: ICONS.dup, action: () => duplicateRowAt(r) },
      { label: "Move row up", hidden: r <= 1 || !!state.filterQ, action: () => moveRowTo(r, r - 1) },
      { label: "Move row down", hidden: r >= state.sheet.rows.length || !!state.filterQ, action: () => moveRowTo(r, r + 1) },
      { div: true },
      { label: "Delete row", icon: ICONS.del, danger: true, hidden: state.sheet.rows.length <= 1, action: () => deleteRowAt(r) },
    ], x, y);
  }

  function insertColAt(idx) {
    pushUndo("Insert column");
    SHT.insertCol(state.sheet, idx);
    state.sheet.cols[idx].name = "Column " + SHT.colLetter(idx);
    state.sheet.cols[idx].width = 136;
    recompute();
    renderAll();
    scheduleSave();
  }

  function deleteColAt(idx) {
    if (state.sheet.cols.length <= 1) return;
    pushUndo("Delete column");
    const name = state.sheet.cols[idx].name;
    SHT.deleteCol(state.sheet, idx);
    state.sel.c = Math.min(state.sel.c, state.sheet.cols.length - 1);
    state.sel.c2 = state.sel.c;
    recompute();
    renderAll();
    scheduleSave();
    showToast("Deleted column '" + name + "'", () => doUndo());
  }

  function insertRowAt(idx) {
    pushUndo("Insert row");
    SHT.insertRow(state.sheet, idx);
    recompute();
    renderAll();
    scheduleSave();
  }

  function duplicateRowAt(r) {
    pushUndo("Duplicate row");
    const copy = state.sheet.rows[r - 1].slice();
    state.sheet.rows.splice(r, 0, copy);
    recompute();
    renderAll();
    scheduleSave();
  }

  function deleteRowAt(r) {
    if (state.sheet.rows.length <= 1) return;
    pushUndo("Delete row");
    SHT.deleteRow(state.sheet, r - 1);
    state.sel.r = Math.min(state.sel.r, state.sheet.rows.length);
    state.sel.r2 = state.sel.r;
    recompute();
    renderAll();
    scheduleSave();
    showToast("Deleted row " + r, () => doUndo());
  }

  function applySort(colIdx, dir) {
    if (!state.sheet) return;
    pushUndo("Sort");
    if (!state.manualSnapshot) state.manualSnapshot = state.sheet.rows.map((r) => r.slice());
    SHT.sortRows(state.sheet, colIdx, dir);
    state.sortState = { col: colIdx, dir: dir };
    recompute();
    renderAll();
    scheduleSave();
  }

  function clearSort() {
    if (!state.sheet || !state.manualSnapshot) return;
    pushUndo("Clear sort");
    state.sheet.rows = state.manualSnapshot.map((r) => r.slice());
    state.manualSnapshot = null;
    state.sortState = null;
    recompute();
    renderAll();
    scheduleSave();
  }

  async function exportActiveCsv() {
    if (!state.sheet || !state.display) return;
    const rows = [state.sheet.cols.map((c) => c.name)];
    for (let r = 1; r <= state.sheet.rows.length; r++) {
      const out = [];
      for (let c = 0; c < state.sheet.cols.length; c++) {
        const v = state.values[r] && state.values[r][c];
        if (SHT.isErr(v)) out.push("#ERR");
        else out.push(state.display[r][c] || "");
      }
      rows.push(out);
    }
    const csv = SHT.toDelimited(rows, ",");
    const filename = [state.activeTitle || "sheet", "csv"].join(".");
    if (state.activeRel) {
      apiPost("/api/export", { c: state.cid, rel: state.activeRel, text: csv }).catch(() => {});
    }
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("Exported " + filename);
  }

  function copySelection(cut) {
    if (!state.sheet || isGhostPos(state.sel.r, state.sel.c)) return;
    const b = selBounds();
    const lines = [];
    for (let r = b.r0; r <= Math.min(b.r1, state.sheet.rows.length); r++) {
      const row = [];
      for (let c = b.c0; c <= Math.min(b.c1, state.sheet.cols.length - 1); c++) {
        row.push((state.display[r] && state.display[r][c]) || "");
      }
      lines.push(row.join("\t"));
    }
    const tsv = lines.join("\n");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(tsv).catch(() => {});
    }
    if (cut) clearSelectionCells();
  }

  function clearSelectionCells() {
    if (!state.sheet || isGhostPos(state.sel.r, state.sel.c)) return;
    const b = selBounds();
    pushUndo("Clear cells");
    for (let r = b.r0; r <= Math.min(b.r1, state.sheet.rows.length); r++) {
      for (let c = b.c0; c <= Math.min(b.c1, state.sheet.cols.length - 1); c++) {
        state.sheet.rows[r - 1][c] = "";
      }
    }
    recompute();
    renderAll();
    scheduleSave();
  }

  function pasteTsvText(text) {
    if (!state.sheet || !text) return;
    const rows = SHT.parseDelimited(text, "\t");
    while (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") rows.pop();
    if (!rows.length) return;
    pushUndo("Paste");
    const startR = state.sel.r;
    const startC = state.sel.c;
    const maxW = Math.max.apply(null, rows.map((r) => r.length));
    while (state.sheet.cols.length < startC + maxW) {
      const nc = state.sheet.cols.length;
      SHT.insertCol(state.sheet, nc);
      state.sheet.cols[nc].name = "Column " + SHT.colLetter(nc);
      state.sheet.cols[nc].width = 136;
    }
    while (state.sheet.rows.length < startR - 1 + rows.length) {
      SHT.insertRow(state.sheet, state.sheet.rows.length);
    }
    for (let i = 0; i < rows.length; i++) {
      for (let j = 0; j < rows[i].length; j++) {
        const rr = startR + i;
        const cc = startC + j;
        const col = state.sheet.cols[cc];
        state.sheet.rows[rr - 1][cc] = SHT.commitValue(col.type, rows[i][j], col.unit);
      }
    }
    state.sel = { r: startR, c: startC, r2: startR + rows.length - 1, c2: startC + maxW - 1 };
    state.isBlankHint = false;
    recompute();
    renderAll();
    scheduleSave();
  }

  function isNarrow() { return window.innerWidth < 900; }
  function railIsOpen() {
    return isNarrow() ? el.sidebar.classList.contains("drawer-open") : !state.railShut;
  }
  function syncRailButtons() {
    const open = railIsOpen();
    el.railShut.setAttribute("aria-expanded", open ? "true" : "false");
    el.railShut.setAttribute("data-tip", open ? "Hide sheets" : "Show sheets");
    el.railShut.setAttribute("aria-label", open ? "Hide sheets" : "Show sheets");
    el.drawerToggle.setAttribute("aria-expanded", open ? "true" : "false");
    // One rail toggle (#railShut) stays in the same spot in the slim collapsed strip.
    el.drawerToggle.hidden = true;
    document.getElementById("appShell").classList.toggle("is-rail-shut", !open);
  }
  function openDrawer() {
    if (isNarrow()) {
      el.sidebar.classList.add("drawer-open");
      el.drawerScrim.hidden = false;
    } else {
      state.railShut = false;
      document.getElementById("appShell").classList.remove("is-rail-shut");
      try { localStorage.setItem("rosecell.railShut", "0"); } catch (e) {}
    }
    syncRailButtons();
  }
  function closeDrawer() {
    if (isNarrow()) {
      el.sidebar.classList.remove("drawer-open");
      el.drawerScrim.hidden = true;
    } else {
      state.railShut = true;
      document.getElementById("appShell").classList.add("is-rail-shut");
      try { localStorage.setItem("rosecell.railShut", "1"); } catch (e) {}
    }
    syncRailButtons();
  }
  function toggleRail() {
    if (railIsOpen()) closeDrawer();
    else openDrawer();
  }

  function applyZoom(idx) {
    state.zoomIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx));
    const pct = ZOOM_STEPS[state.zoomIdx];
    el.ledgerTable.style.zoom = pct + "%";
    el.btnZoom.textContent = pct + "%";
  }

  el.drawerToggle.addEventListener("click", () => toggleRail());
  el.railShut = $("railShut");
  el.btnMore = $("btnMore");
  el.cartBtn = $("cartBtn");
  el.railShut.addEventListener("click", () => toggleRail());
  try { if (localStorage.getItem("rosecell.railShut") === "1") { state.railShut = true; document.getElementById("appShell").classList.add("is-rail-shut"); } } catch (e) {}
  syncRailButtons();
  window.addEventListener("resize", syncRailButtons);
  el.drawerScrim.addEventListener("click", closeDrawer);

  el.btnNewSheet.addEventListener("click", () => createNewSheet());
  el.btnEmptyNewSheet.addEventListener("click", () => createNewSheet());
  el.btnNewFolder.addEventListener("click", () => createNewFolder());
  el.btnUndo.addEventListener("click", doUndo);
  el.btnRedo.addEventListener("click", doRedo);
  el.btnZoom.addEventListener("click", () => applyZoom(2));

  el.vossToastUndo.addEventListener("click", async () => {
    const fn = state.toastUndoFn;
    el.vossToast.hidden = true;
    state.toastUndoFn = null;
    if (fn) await fn();
  });

  el.bcFolder.addEventListener("click", () => {
    if (!state.activeFolder) return;
    if (window.innerWidth < 900) openDrawer();
    if (state.activeFolder.collapsed) toggleFolderCollapse(state.activeFolder, false);
    const rowEl = el.sidebarTree.querySelector('.folder-row[data-folder-rel="' + CSS.escape(state.activeFolder.rel) + '"]');
    if (rowEl) {
      rowEl.classList.add("flash-hl");
      rowEl.scrollIntoView({ block: "nearest" });
      setTimeout(() => rowEl.classList.remove("flash-hl"), 700);
    }
  });

  el.bcSheet.addEventListener("click", () => {
    if (!state.activeRel) return;
    el.bcSheet.hidden = true;
    el.bcRenameInput.value = state.activeTitle;
    el.bcRenameInput.hidden = false;
    el.bcRenameInput.focus();
    el.bcRenameInput.select();
  });

  let bcDone = false;
  async function commitBcRename() {
    if (bcDone || el.bcRenameInput.hidden) return;
    bcDone = true;
    const val = el.bcRenameInput.value.trim();
    el.bcRenameInput.hidden = true;
    el.bcSheet.hidden = false;
    if (val && val !== state.activeTitle && state.activeRel) {
      const res = await apiPost("/api/rename", { c: state.cid, rel: state.activeRel, name: val });
      if (res && res.ok) {
        state.activeRel = res.rel;
        state.activeTitle = res.title;
        await loadTree();
        renderBreadcrumb();
      }
    }
    bcDone = false;
  }
  el.bcRenameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); commitBcRename(); }
    else if (e.key === "Escape") { el.bcRenameInput.hidden = true; el.bcSheet.hidden = false; }
  });
  el.bcRenameInput.addEventListener("blur", commitBcRename);

  el.btnType.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!el.typePopover.hidden) { closeAllPopovers(); return; }
    openTypePopover(el.btnType.getBoundingClientRect());
  });

  el.typeGrid.querySelectorAll(".type-opt").forEach((btn) => {
    btn.addEventListener("click", () => {
      setActiveColsType(btn.dataset.type);
      closeAllPopovers();
    });
  });
  el.decMinus.addEventListener("click", () => stepActiveColsDecimals(-1));
  el.decPlus.addEventListener("click", () => stepActiveColsDecimals(1));
  el.unitInput.addEventListener("input", () => setActiveColsUnit(el.unitInput.value));
  el.unitChips.querySelectorAll(".unit-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const c = Math.min(state.sel.c, state.sheet.cols.length - 1);
      const cur = state.sheet.cols[c].unit || "";
      setActiveColsUnit(cur === chip.dataset.unit ? "" : chip.dataset.unit);
    });
  });

  el.btnTint.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!el.tintPopover.hidden) { closeAllPopovers(); return; }
    closeAllPopovers();
    el.btnTint.setAttribute("aria-expanded", "true");
    positionPopover(el.tintPopover, el.btnTint.getBoundingClientRect(), false);
  });
  el.tintSwatches.querySelectorAll(".tint-swatch-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.sheet || isGhostPos(state.sel.r, state.sel.c)) return;
      const tint = btn.dataset.tint;
      const b = selBounds();
      pushUndo("Apply tint");
      const activeCol = state.sheet.cols[state.sel.c];
      if (activeCol.type === "tag" && tint) {
        const raw = String(state.sheet.rows[state.sel.r - 1][state.sel.c] || "").trim();
        if (raw) {
          const tag = findOrCreateTag(activeCol, raw);
          if (tag) tag.pigment = tint;
        }
      } else {
        for (let r = b.r0; r <= Math.min(b.r1, state.sheet.rows.length); r++) {
          for (let c = b.c0; c <= Math.min(b.c1, state.sheet.cols.length - 1); c++) {
            setCellTint(r, c, tint);
          }
        }
      }
      closeAllPopovers();
      renderAll();
      scheduleSave();
    });
  });

  el.btnAlign.addEventListener("click", () => {
    if (!state.sheet) return;
    const order = ["left", "center", "right", "auto"];
    const c = Math.min(state.sel.c, state.sheet.cols.length - 1);
    const cur = state.sheet.cols[c].align || "auto";
    const next = order[(order.indexOf(cur) + 1) % order.length];
    pushUndo("Change alignment");
    state.sheet.cols[c].align = next;
    renderAll();
    scheduleSave();
  });

  function syncSortClear() {
    const clear = el.sortPopover.querySelector('[data-sort="clear"]');
    if (!clear) return;
    const active = !!state.sortState;
    clear.hidden = !active;
    const div = clear.previousElementSibling;
    if (div && div.classList.contains("ctx-div")) div.hidden = !active;
  }
  el.btnSort.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!el.sortPopover.hidden) { closeAllPopovers(); return; }
    closeAllPopovers();
    el.btnSort.setAttribute("aria-expanded", "true");
    syncSortClear();
    positionPopover(el.sortPopover, el.btnSort.getBoundingClientRect(), false);
  });
  el.sortPopover.querySelectorAll("[data-sort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.sort;
      const c = Math.min(state.sel.c, state.sheet.cols.length - 1);
      closeAllPopovers();
      if (mode === "clear") clearSort();
      else applySort(c, mode);
    });
  });

  el.btnMore.addEventListener("mousedown", (e) => { e.stopPropagation(); });
  el.btnMore.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = el.btnMore.getBoundingClientRect();
    menuOwner = "btnMore";
    showContextMenu([
      { label: "Export CSV", hidden: !state.sheet, action: () => exportActiveCsv() },
      { label: "Duplicate sheet", kbd: "Ctrl+D", hidden: !state.activeRel, action: () => duplicateSheetByRel(state.activeRel) },
      { label: "Clear filter", hidden: !state.filterQ, action: () => setFilter("") },
      { div: true },
      { label: "Keyboard shortcuts", kbd: "?", action: () => showShortcuts() },
    ], r.right, r.bottom + 6, null, true);
  });

  document.addEventListener("mousedown", (e) => {
    if (e.target.closest(".voss-popover") || e.target.closest(".ctx-menu") || e.target.closest("#btnType") || e.target.closest("#btnTint") || e.target.closest("#btnSort") || e.target.closest("#btnMore") || e.target.closest("#cartBtn")) {
      return;
    }
    closeAllPopovers();
  });

  function isEditableTarget(t) {
    return !!(t && t.closest && t.closest('input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'));
  }

  document.addEventListener("contextmenu", (e) => {
    if (isEditableTarget(e.target)) return;
    e.preventDefault();
  });

  document.addEventListener("paste", (e) => {
    if (isEditableTarget(document.activeElement) || isEditableTarget(e.target)) return;
    const text = e.clipboardData && e.clipboardData.getData("text/plain");
    if (text && state.sheet) {
      e.preventDefault();
      pasteTsvText(text);
    }
  });

  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;

    if (!el.typePopover.hidden) {
      if (e.key === "Escape") { closeAllPopovers(); return; }
      if (e.key === "ArrowLeft" || e.key === "-") { e.preventDefault(); stepActiveColsDecimals(-1); return; }
      if (e.key === "ArrowRight" || e.key === "+" || e.key === "=") { e.preventDefault(); stepActiveColsDecimals(1); return; }
    }
    if (!el.vossModalBackdrop.hidden) {
      if (e.key === "Escape") { el.vossModalBackdrop.hidden = true; return; }
    }
    if (e.key === "Escape") {
      const menuWasOpen = !el.ctxMenu.hidden || !el.typePopover.hidden || !el.tintPopover.hidden || !el.sortPopover.hidden || !el.tagPopover.hidden;
      closeAllPopovers();
      if (!menuWasOpen && notesNarrow() && closeNotesOverlay()) { el.gridWrap.focus(); return; }
      if (isNarrow()) closeDrawer();
      return;
    }

    const inInput = isEditableTarget(document.activeElement);
    if (mod && e.shiftKey && e.key.toLowerCase() === "n") { e.preventDefault(); toggleNotes(true); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); if (state.sheet) { el.filter.focus(); el.filter.select(); } return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); if (!railIsOpen()) openDrawer(); el.railSearch.focus(); el.railSearch.select(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === "b") { e.preventDefault(); toggleRail(); return; }
    if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); if (window.RCNotes) RCNotes.read(); clearTimeout(state.saveTimer); flushSave().then(() => showToast("Saved")); return; }
    if (inInput) return;
    if (e.key === "?" && state.sheet) { e.preventDefault(); showShortcuts(); return; }
    if (e.key === "F2" && state.activeRel && document.activeElement === el.bcSheet) { return; }

    if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); doUndo(); return; }
    if (mod && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) { e.preventDefault(); doRedo(); return; }
    if (mod && e.key.toLowerCase() === "c") { e.preventDefault(); copySelection(false); return; }
    if (mod && e.key.toLowerCase() === "x") { e.preventDefault(); copySelection(true); return; }
    if (mod && e.altKey && e.key.toLowerCase() === "n") { e.preventDefault(); createNewFolder(); return; }
    if (mod && e.key.toLowerCase() === "n") { e.preventDefault(); createNewSheet(); return; }
    if (mod && e.key.toLowerCase() === "d" && state.activeRel) { e.preventDefault(); duplicateSheetByRel(state.activeRel); return; }
    if (mod && (e.key === "=" || e.key === "+")) { e.preventDefault(); applyZoom(state.zoomIdx + 1); return; }
    if (mod && e.key === "-") { e.preventDefault(); applyZoom(state.zoomIdx - 1); return; }
    if (mod && e.key === "0") { e.preventDefault(); applyZoom(2); return; }

    if (!state.sheet) return;
    const nr = state.sheet.rows.length;
    const nc = state.sheet.cols.length;

    if (e.key === "ArrowUp")    { e.preventDefault(); moveSelection(-1, 0); return; }
    if (e.key === "ArrowDown")  { e.preventDefault(); moveSelection(1, 0); return; }
    if (e.key === "ArrowLeft")  { e.preventDefault(); moveSelection(0, -1); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); moveSelection(0, 1); return; }
    if (e.key === "Tab")        { e.preventDefault(); moveSelection(0, e.shiftKey ? -1 : 1); return; }
    if (e.key === "Home")       { e.preventDefault(); selectRange(mod ? 1 : state.sel.r, 0, mod ? 1 : state.sel.r, 0); return; }

    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      clearSelectionCells();
      return;
    }

    if (e.key === " " && !isGhostPos(state.sel.r, state.sel.c) && state.sheet.cols[state.sel.c].type === "check") {
      e.preventDefault();
      toggleCheckCell(state.sel.r, state.sel.c);
      return;
    }

    if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      if (state.sel.c === nc) { materializeGhostColumn(state.sel.r, false); return; }
      if (state.sel.r === nr + 1) { materializeGhostRow(state.sel.c); return; }
      startEditCell(state.sel.r, state.sel.c, { selectAll: false });
      return;
    }

    if (e.key.length === 1 && !mod && !e.altKey) {
      e.preventDefault();
      if (state.sel.c === nc) materializeGhostColumn(state.sel.r, false, e.key);
      else if (state.sel.r === nr + 1) materializeGhostRow(state.sel.c, e.key);
      else startEditCell(state.sel.r, state.sel.c, { seed: e.key });
    }
  });


  // ---------- cartridge menu (standalone top bar): Dress-up… ▸ per-ROM skin picker, Restart ROM ----------
  function dressUpItems() {
    const d = window.__dsc;
    const choice = d && d.choice ? d.choice() : "system";
    const items = [
      { label: "Rom's own look", rwIcon: "decorate", checked: choice === "native", action: () => { if (d && d.pick) d.pick("native"); } },
      { label: "Follow Rosewood OS", rwIcon: "decorate", checked: choice === "system", action: () => { if (d && d.pick) d.pick("system"); } },
    ];
    const shelf = d && d.list ? d.list().slice() : [];
    const seen = new Set(shelf.map((x) => x.code));
    [["cc.dex", "DEX_DARK"], ["cc.dxl", "DEX_LIGHT"]].forEach(([code, nm]) => { if (!seen.has(code)) shelf.push({ code: code, name: nm }); });
    shelf.forEach((sk) => {
      const label = sk.code === "cc.dex" ? "Orbital Obsidian" : sk.code === "cc.dxl" ? "Solar Alabaster" : String(sk.label || sk.name || sk.code).replace(/_/g, " ");
      items.push({ label: label, rwIcon: "decorate", checked: choice === sk.code, action: () => { if (d && d.pick) d.pick(sk.code); } });
    });
    return items;
  }
  const cartBtn = $("cartBtn");
  if (cartBtn) {
    cartBtn.addEventListener("mousedown", (e) => { e.stopPropagation(); });
    cartBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const r = cartBtn.getBoundingClientRect();
      menuOwner = "cartBtn";
      showContextMenu([
        { label: "Dress-up…", rwIcon: "dress", submenu: dressUpItems() },
        { div: true },
        { label: "Restart ROM", rwIcon: "restart", action: () => location.reload() },
      ], r.left, r.bottom + 6);
    });
  }

  // ---------- restored roseCELL features: sheet notes, column notes, filter rows, row/column moves ----------
  el.notesToggle = $("notesToggle");
  el.notesDot = $("notesDot");
  el.notesClose = $("notesClose");
  el.filter = $("filter");
  el.statusFilter = $("statusFilter");
  el.filterCount = $("filterCount");
  el.railSearch = $("railSearch");
  el.vossModalText = $("vossModalText");

  function notesOff() { return !state.sheet || state.notesState === "taken"; }
  function notesNarrow() { return window.innerWidth <= 760; }
  function syncNotesScrim() {
    const scrim = $("notesScrim");
    if (!scrim) return;
    scrim.hidden = !(notesNarrow() && window.RCNotes && RCNotes.isOpen() && !notesOff());
  }
  function closeNotesOverlay() {
    if (!window.RCNotes || !RCNotes.isOpen()) return false;
    RCNotes.setOpen(false);
    syncNotesButton();
    syncNotesScrim();
    return true;
  }

  function syncNotesButton() {
    const off = notesOff();
    el.notesToggle.hidden = off;
    if (off && window.RCNotes) RCNotes.setOpen(false);
    const open = !!(window.RCNotes && RCNotes.isOpen());
    el.notesToggle.setAttribute("aria-pressed", open ? "true" : "false");
    el.notesToggle.classList.toggle("is-on", open);
    const has = !!(state.sheet && (state.sheet.notes || "").trim());
    el.notesDot.hidden = !has || open;
    el.notesToggle.setAttribute("data-tip", open ? "Hide sheet notes" : (has ? "Sheet notes" : "Add sheet notes"));
  }

  function toggleNotes(focus) {
    if (notesOff() || !window.RCNotes) return;
    const open = !RCNotes.isOpen();
    RCNotes.setOpen(open);
    syncNotesButton();
    syncNotesScrim();
    if (open && focus !== false) RCNotes.focus();
    else if (!open) el.gridWrap.focus();
  }

  if (window.RCNotes) {
    RCNotes.bind({
      has: () => !!state.sheet,
      get: () => (state.sheet ? state.sheet.notes || "" : ""),
      set: (md) => { if (state.sheet) state.sheet.notes = md; },
      save: () => { scheduleSave(); syncNotesButton(); },
      commit: (before, now) => {
        if (!state.sheet) return;
        const snap = SHT.clone(state.sheet);
        snap.notes = before;
        state.undoStack.push({ label: "Edit sheet notes", sheet: snap, sel: Object.assign({}, state.sel), sortState: state.sortState ? Object.assign({}, state.sortState) : null });
        if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
        state.redoStack = [];
        state.sheet.notes = now;
        updateUndoButtons();
        scheduleSave();
        syncNotesButton();
      },
      onToggle: () => syncNotesButton(),
    });
  }
  el.notesToggle.addEventListener("click", () => toggleNotes(true));
  el.notesClose.addEventListener("click", () => toggleNotes(false));
  $("notesScrim").addEventListener("click", () => { if (closeNotesOverlay()) el.gridWrap.focus(); });
  window.addEventListener("resize", syncNotesScrim);

  // undo/redo must also refresh the notes pane
  const _renderAll = renderAll;
  renderAll = function () {
    _renderAll();
    if (window.RCNotes && state.sheet && document.activeElement !== RCNotes.flow) RCNotes.paint(false);
    syncNotesButton();
    paintFilterStatus();
  };

  function visibleRowNumbers() {
    const nr = state.sheet.rows.length;
    if (!state.filterQ) {
      const all = [];
      for (let r = 1; r <= nr; r++) all.push(r);
      return all;
    }
    return SHT.filterRows(state.sheet, state.filterQ, state.display).map((i) => i + 1);
  }
  function paintFilterStatus() {
    const text = (!state.sheet || !state.filterQ) ? "" : visibleRowNumbers().length + " of " + state.sheet.rows.length;
    if (el.statusFilter) el.statusFilter.textContent = text ? "Showing " + text + " rows" : "";
    if (el.filterCount) { el.filterCount.textContent = text; el.filterCount.hidden = !text; }
  }
  function setFilter(q) {
    state.filterQ = String(q || "");
    if (el.filter.value !== state.filterQ) el.filter.value = state.filterQ;
    if (state.sheet) { renderGrid(); renderStatusBar(); paintFilterStatus(); }
  }
  el.filter.addEventListener("input", () => setFilter(el.filter.value));
  el.filter.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setFilter(""); el.gridWrap.focus(); }
    if (e.key === "Enter") { e.preventDefault(); el.gridWrap.focus(); }
  });

  // column notes (restored): a small note per column, shown when hovering the column header
  function editColNote(c) {
    const col = state.sheet && state.sheet.cols[c];
    if (!col || notesOff()) return;
    promptModal({
      title: "Note for column " + SHT.colLetter(c) + (col.name ? " · " + col.name : ""),
      value: col.note || "",
      ok: "Save note",
      multiline: true,
    }).then((v) => {
      if (v == null || v === (col.note || "")) return;
      pushUndo("Edit column note");
      state.sheet.cols[c].note = v;
      renderAll();
      scheduleSave();
    });
  }

  function moveRowTo(r, to) {
    if (!state.sheet) return;
    pushUndo("Move row");
    if (!SHT.moveRow(state.sheet, r - 1, to - 1)) { state.undoStack.pop(); return; }
    state.sel = { r: to, c: 0, r2: to, c2: state.sheet.cols.length - 1 };
    recompute();
    renderAll();
    scheduleSave();
  }
  function moveColTo(c, to) {
    if (!state.sheet) return;
    pushUndo("Move column");
    if (!SHT.moveCol(state.sheet, c, to)) { state.undoStack.pop(); return; }
    state.sel = { r: 1, c: to, r2: state.sheet.rows.length, c2: to };
    recompute();
    renderAll();
    scheduleSave();
  }

  function openCellMenu(r, c, x, y) {
    if (!state.sheet) return;
    const col = state.sheet.cols[c] || {};
    showContextMenu([
      { label: "Cut", kbd: "Ctrl+X", action: () => { el.gridWrap.focus(); copySelection(true); } },
      { label: "Copy", kbd: "Ctrl+C", action: () => { el.gridWrap.focus(); copySelection(false); } },
      { label: "Paste", kbd: "Ctrl+V", action: () => pasteFromClipboard() },
      { label: "Clear cells", kbd: "Del", action: () => clearSelectionCells() },
      { div: true },
      { label: "Insert row above", action: () => insertRowAt(r - 1) },
      { label: "Insert row below", action: () => insertRowAt(r) },
      { label: "Move row up", hidden: r <= 1 || !!state.filterQ, action: () => moveRowTo(r, r - 1) },
      { label: "Move row down", hidden: r >= state.sheet.rows.length || !!state.filterQ, action: () => moveRowTo(r, r + 1) },
      { div: true },
      { label: "Column note…", hidden: notesOff(), action: () => editColNote(c) },
      { label: "Sort A → Z", action: () => applySort(c, "asc") },
      { label: "Sort Z → A", action: () => applySort(c, "desc") },
      { div: true },
      { label: "Delete row", danger: true, hidden: state.sheet.rows.length <= 1, action: () => deleteRowAt(r) },
    ], x, y);
  }
  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) pasteTsvText(text);
    } catch (e) {
      showToast("Press Ctrl+V to paste here.");
    }
  }

  // prompt modal (skin-styled) for column notes
  function promptModal(o) {
    return new Promise((resolve) => {
      el.vossModalTitle.textContent = o.title;
      el.vossModalBody.textContent = o.message || "";
      el.vossModalBody.hidden = !o.message;
      el.vossModalText.hidden = !o.multiline;
      el.vossModalText.value = o.value || "";
      el.vossModalActions.innerHTML = "";
      const cancel = document.createElement("button");
      cancel.type = "button"; cancel.className = "modal-btn"; cancel.textContent = "Cancel";
      const ok = document.createElement("button");
      ok.type = "button"; ok.className = "modal-btn primary"; ok.textContent = o.ok || "Save";
      const done = (v) => { el.vossModalBackdrop.hidden = true; el.vossModalText.hidden = true; resolve(v); };
      cancel.addEventListener("click", () => done(null));
      ok.addEventListener("click", () => done(el.vossModalText.value));
      el.vossModalText.onkeydown = (e) => {
        if (e.key === "Escape") { e.preventDefault(); done(null); }
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); done(el.vossModalText.value); }
      };
      el.vossModalActions.append(cancel, ok);
      el.vossModalActions.classList.add("is-row");
      el.vossModalBackdrop.hidden = false;
      el.vossModalText.focus();
    });
  }

  // keyboard shortcuts sheet
  const SHORTCUTS = [
    ["Sheet notes", "Ctrl+Shift+N"], ["Filter rows", "Ctrl+Shift+F"], ["Find a sheet", "Ctrl+K"], ["Show or hide sheets", "Ctrl+B"],
    ["Edit cell", "Enter / F2"], ["Move", "Arrow keys"], ["Next / previous cell", "Tab / Shift+Tab"], ["Clear cells", "Delete"],
    ["Undo / redo", "Ctrl+Z / Ctrl+Y"], ["Copy / cut / paste", "Ctrl+C / Ctrl+X / Ctrl+V"], ["Save now", "Ctrl+S"],
    ["New sheet / new folder", "Ctrl+N / Ctrl+Alt+N"], ["Duplicate sheet", "Ctrl+D"], ["Rename sheet", "F2 on the title"],
    ["Zoom", "Ctrl++ / Ctrl+- / Ctrl+0"], ["Keyboard shortcuts", "?"], ["Close menu or dialog", "Esc"],
  ];
  function showShortcuts() {
    el.vossModalTitle.textContent = "Keyboard shortcuts";
    el.vossModalBody.hidden = false;
    el.vossModalBody.innerHTML = "";
    const dl = document.createElement("dl");
    dl.className = "rw-keys";
    SHORTCUTS.forEach(([a, k]) => {
      const dt = document.createElement("dt"); dt.textContent = a;
      const dd = document.createElement("dd"); const kb = document.createElement("kbd"); kb.textContent = k; dd.appendChild(kb);
      dl.append(dt, dd);
    });
    el.vossModalBody.appendChild(dl);
    el.vossModalActions.innerHTML = "";
    const ok = document.createElement("button");
    ok.type = "button"; ok.className = "modal-btn primary"; ok.textContent = "Done";
    ok.addEventListener("click", () => { el.vossModalBackdrop.hidden = true; });
    el.vossModalActions.append(ok);
    el.vossModalActions.classList.add("is-row");
    el.vossModalBackdrop.hidden = false;
    ok.focus();
  }

  // rail search: find a sheet by name
  function applyRailSearch() {
    const q = state.railQuery.trim().toLowerCase();
    el.sidebarTree.querySelectorAll(".sheet-item").forEach((it) => {
      const name = (it.querySelector(".sheet-item-name") || it).textContent.toLowerCase();
      it.hidden = !!q && name.indexOf(q) < 0;
    });
    el.sidebarTree.querySelectorAll(".folder-group").forEach((g) => {
      const any = Array.from(g.querySelectorAll(".sheet-item")).some((it) => !it.hidden);
      g.hidden = !!q && !any;
      if (q) g.querySelectorAll(".sheet-item").forEach((it) => { if (!it.hidden) it.closest(".folder-group").hidden = false; });
    });
  }
  el.railSearch.addEventListener("input", () => { state.railQuery = el.railSearch.value; applyRailSearch(); });
  el.railSearch.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { el.railSearch.value = ""; state.railQuery = ""; applyRailSearch(); el.gridWrap.focus(); }
  });
  const _renderSidebar = renderSidebar;
  renderSidebar = function () { _renderSidebar(); applyRailSearch(); };

  // notes right-click: keep the shared spelling menu, add Hide sheet notes
  if (window.RW) RW.spellIcons["Hide sheet notes"] = "note";

  loadTree();
})();
