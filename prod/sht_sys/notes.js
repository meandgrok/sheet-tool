/* roseCELL · whole-sheet notes pane (restored 20261227 from the Dec 19 SHEET build, commit 408c9c4).
   The notes are rendered markdown written in place, using ROSEDOC MED's renderer (page.js, window.MED).
   "# " .. "###### " at the start of a line makes a heading, "- " a bullet, and **bold** / *italic*
   format as you type. The markdown is saved in the sheet's .md sidecar beside the CSV. */
(function () {
  "use strict";
  var MED = window.MED;
  var notesEl = document.getElementById("notes"), flow = document.getElementById("notesFlow");
  var hooks = { has: function () { return false; }, get: function () { return ""; }, set: function () {}, save: function () {}, commit: function () {} };
  var notesBefore = null;
  var pendingOutside = null;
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
    if (flow.dataset.dirty === "1") hooks.set(notesMarkdown());
  }
  try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch (e) {}
  flow.addEventListener("focus", function () { notesBefore = hooks.has() ? hooks.get() : null; });
  flow.addEventListener("input", function (e) {
    flow.dataset.dirty = "1";
    // fixes dec16: a mark that closed at the end of a line leaves the caret right after the mark; Chrome then
    // types the next character inside it (and turns a space typed there into a non-breaking space).
    // beforeinput noted that spot, so the typed character is moved back out after the mark.
    var spot = pendingOutside; pendingOutside = null;
    if (!spot) liveMarks(e);
    hooks.save();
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
          flow.dataset.dirty = "1"; hooks.save();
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
    flow.dataset.dirty = "1"; hooks.save();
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
    if (!hooks.has() || notesBefore == null) return;
    if (flow.dataset.dirty !== "1") { notesBefore = null; return; }
    var now = notesMarkdown();
    if (now !== notesBefore) {
      hooks.commit(notesBefore, now);
    } else {
      hooks.set(now);
    }
    notesBefore = null;
  });

  function paintNotes(fresh) {
    MED.render(flow, hooks.get() || "");
    flow.dataset.dirty = "";
    notesBefore = null;
    if (fresh) setNotesOpen(!!(hooks.get() || "").trim());
  }
  function setNotesOpen(open) {
    notesEl.hidden = !open;
    if (hooks.onToggle) hooks.onToggle(open);
  }
  function isOpen() { return !notesEl.hidden; }
  window.RCNotes = {
    flow: flow,
    read: readNotes,
    paint: paintNotes,
    setOpen: setNotesOpen,
    isOpen: isOpen,
    markdown: notesMarkdown,
    bind: function (h) { for (var k in h) hooks[k] = h[k]; },
    focus: function () { flow.focus(); },
  };
})();
