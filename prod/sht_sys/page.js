/* ROSEDOC MED · cc.rdm
   The page is the rendered note. This file turns that page into markdown
   and markdown back into the page. The marks stay in the file. */
(function () {
  "use strict";

  function el(tag) {
    return document.createElement(tag);
  }

  function make(kind, level) {
    if (kind === "hr") {
      var rule = el("hr");
      rule.dataset.kind = "hr";
      return rule;
    }
    if (kind === "ul" || kind === "ol") {
      var list = el(kind);
      list.dataset.kind = kind;
      return list;
    }
    var tag = "p";
    if (kind === "h") tag = "h" + String(level || 1);
    else if (kind === "q") tag = "blockquote";
    else if (kind === "code") tag = "pre";
    var node = el(tag);
    if (kind === "h") {
      node.dataset.kind = "h";
      node.dataset.level = String(level || 1);
    } else if (kind === "q") node.dataset.kind = "q";
    else if (kind === "code") node.dataset.kind = "code";
    else node.dataset.kind = "p";
    node.spellcheck = kind === "code" ? false : true;
    return node;
  }

  function makeLi() {
    var item = el("li");
    item.spellcheck = true;
    return item;
  }

  // RDM_RELLINK 20261130 (RDM-K): a link may be relative (night-watch, ./a, ../b, #part, /x)
  // or http(s) / mailto. Any other scheme (javascript:, data:, vbscript:, file: ...), a
  // protocol-relative //host, a backslash, a space or a control character keeps it plain text.
  function safeHref(href) {
    var h = String(href || "");
    if (!h || /[\s\u0000-\u001f\u007f\\<>"]/.test(h)) return "";
    if (h.indexOf("//") === 0) return "";
    var scheme = /^([a-zA-Z][a-zA-Z0-9+.\-]*):/.exec(h);
    if (scheme && !/^(https?|mailto)$/i.test(scheme[1])) return "";
    return h;
  }

  function isOutsideHref(href) {
    return /^(https?|mailto):/i.test(String(href || ""));
  }

  function parseInline(text, into) {
    var i = 0;
    while (i < text.length) {
      var c = text.charAt(i);
      if (c === "\\" && i + 1 < text.length) {
        into.push({ t: "text", v: text.charAt(i + 1) });
        i += 2;
        continue;
      }
      if (c === "`") {
        var endCode = text.indexOf("`", i + 1);
        if (endCode > i + 1) {
          into.push({ t: "code", v: text.slice(i + 1, endCode) });
          i = endCode + 1;
          continue;
        }
      }
      if (text.slice(i, i + 2) === "**") {
        var endStrong = text.indexOf("**", i + 2);
        if (endStrong > i + 2) {
          var strongKids = [];
          parseInline(text.slice(i + 2, endStrong), strongKids);
          into.push({ t: "strong", kids: strongKids });
          i = endStrong + 2;
          continue;
        }
      }
      if (c === "*") {
        var endEm = text.indexOf("*", i + 1);
        if (endEm > i + 1 && text.charAt(i + 1) !== " ") {
          var emKids = [];
          parseInline(text.slice(i + 1, endEm), emKids);
          into.push({ t: "em", kids: emKids });
          i = endEm + 1;
          continue;
        }
      }
      if (c === "[") {
        var link = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(text.slice(i));
        if (link && safeHref(link[2])) {
          into.push({ t: "a", v: link[1], href: link[2] });
          i += link[0].length;
          continue;
        }
      }
      var start = i;
      i += 1;
      while (i < text.length && "\\`*[".indexOf(text.charAt(i)) < 0) i += 1;
      into.push({ t: "text", v: text.slice(start, i) });
    }
  }

  function paint(parent, tokens) {
    tokens.forEach(function (tok) {
      if (tok.t === "text") {
        parent.appendChild(document.createTextNode(tok.v));
        return;
      }
      if (tok.t === "strong") {
        var strong = el("strong");
        paint(strong, tok.kids || []);
        parent.appendChild(strong);
        return;
      }
      if (tok.t === "em") {
        var em = el("em");
        paint(em, tok.kids || []);
        parent.appendChild(em);
        return;
      }
      if (tok.t === "code") {
        var code = el("code");
        code.textContent = tok.v;
        parent.appendChild(code);
        return;
      }
      if (tok.t === "a") {
        var a = el("a");
        a.setAttribute("href", tok.href);
        a.textContent = tok.v;
        parent.appendChild(a);
      }
    });
  }

  function fill(node, text) {
    while (node.firstChild) node.removeChild(node.firstChild);
    if (node.dataset.kind === "code") {
      node.textContent = text || "";
      node.classList.toggle("is-blank", !String(text || "").trim());
      return;
    }
    var lines = String(text || "").split("\n");
    lines.forEach(function (line, idx) {
      if (idx) node.appendChild(el("br"));
      var tokens = [];
      parseInline(line, tokens);
      paint(node, tokens);
    });
    if (!node.firstChild) node.appendChild(el("br"));
    node.classList.toggle("is-blank", !String(text || "").trim());
  }

  function isBlockLine(line) {
    return (
      /^```/.test(line.trim()) ||
      /^#{1,6}\s+/.test(line) ||
      /^>\s?/.test(line) ||
      /^[-*]\s+/.test(line) ||
      /^\d+\.\s+/.test(line) ||
      /^(-{3,}|\*{3,})$/.test(line.trim())
    );
  }

  function parseBlocks(src) {
    var lines = String(src || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    var i = 0;
    var blocks = [];
    while (i < lines.length) {
      if (/^\s*$/.test(lines[i])) {
        i += 1;
        continue;
      }
      var line = lines[i];
      if (line.trim().indexOf("```") === 0) {
        var lang = line.trim().slice(3).trim();
        i += 1;
        var buf = [];
        while (i < lines.length && lines[i].trim().indexOf("```") !== 0) {
          buf.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        blocks.push({ kind: "code", text: buf.join("\n"), lang: lang });
        continue;
      }
      var heads = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heads) {
        blocks.push({ kind: "h", level: heads[1].length, text: heads[2] });
        i += 1;
        continue;
      }
      if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
        blocks.push({ kind: "hr" });
        i += 1;
        continue;
      }
      if (/^>\s?/.test(line)) {
        var bits = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          bits.push(lines[i].replace(/^>\s?/, ""));
          i += 1;
        }
        blocks.push({ kind: "q", text: bits.join("\n") });
        continue;
      }
      if (/^[-*]\s+/.test(line)) {
        var items = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^[-*]\s+/, ""));
          i += 1;
        }
        blocks.push({ kind: "ul", items: items });
        continue;
      }
      if (/^\d+\.\s+/.test(line)) {
        var nums = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
          nums.push(lines[i].replace(/^\d+\.\s+/, ""));
          i += 1;
        }
        blocks.push({ kind: "ol", items: nums });
        continue;
      }
      var para = [line];
      i += 1;
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockLine(lines[i])) {
        para.push(lines[i]);
        i += 1;
      }
      blocks.push({ kind: "p", text: para.join(" ") });
    }
    return blocks;
  }

  function renderBlock(block) {
    if (block.kind === "hr") return make("hr");
    if (block.kind === "ul" || block.kind === "ol") {
      var list = make(block.kind);
      (block.items || []).forEach(function (item) {
        var li = makeLi();
        fill(li, item);
        list.appendChild(li);
      });
      if (!list.firstChild) {
        var empty = makeLi();
        empty.appendChild(el("br"));
        list.appendChild(empty);
      }
      return list;
    }
    if (block.kind === "code") {
      var pre = make("code");
      if (block.lang) pre.dataset.lang = block.lang;
      fill(pre, block.text || "");
      return pre;
    }
    var node = make(block.kind === "h" ? "h" : block.kind, block.level);
    fill(node, block.text || "");
    return node;
  }

  function render(flow, src) {
    while (flow.firstChild) flow.removeChild(flow.firstChild);
    var blocks = parseBlocks(src);
    if (!blocks.length) {
      var blank = make("p");
      blank.classList.add("is-blank");
      blank.appendChild(el("br"));
      flow.appendChild(blank);
      return;
    }
    blocks.forEach(function (block) {
      flow.appendChild(renderBlock(block));
    });
  }

  function escapeText(value) {
    return String(value || "").replace(/[\\`*\[]/g, "\\$&");
  }

  function serializeInline(node) {
    var out = "";
    node.childNodes.forEach(function (child) {
      if (child.nodeType === 3) {
        out += escapeText(child.textContent);
        return;
      }
      if (child.nodeType !== 1) return;
      var name = child.nodeName;
      if (name === "BR") {
        out += "\n";
        return;
      }
      if (name === "STRONG" || name === "B") {
        out += "**" + serializeInline(child) + "**";
        return;
      }
      if (name === "EM" || name === "I") {
        out += "*" + serializeInline(child) + "*";
        return;
      }
      if (name === "CODE") {
        out += "`" + child.textContent.replace(/`/g, "") + "`";
        return;
      }
      if (name === "A") {
        var href = safeHref(child.getAttribute("href") || "");
        if (href) out += "[" + serializeInline(child) + "](" + href + ")";
        else out += serializeInline(child);
        return;
      }
      if (name === "DIV" || name === "P") {
        if (out && !out.endsWith("\n")) out += "\n";
        out += serializeInline(child);
        return;
      }
      out += serializeInline(child);
    });
    return out;
  }

  function oneLine(value) {
    return value.replace(/\s*\n\s*/g, " ").replace(/\s+$/g, "").replace(/^\s+/g, "");
  }

  function serializeCode(node) {
    var out = "";
    function walk(parent) {
      parent.childNodes.forEach(function (child) {
        if (child.nodeType === 3) out += child.textContent;
        else if (child.nodeName === "BR") out += "\n";
        else if (child.nodeType === 1) {
          if (child.nodeName === "DIV" || child.nodeName === "P") {
            if (out && !out.endsWith("\n")) out += "\n";
          }
          walk(child);
        }
      });
    }
    walk(node);
    return out.replace(/\n$/, "");
  }

  function serializeBlock(node) {
    if (!node || node.nodeType !== 1) return "";
    if (node.dataset.kind === "hr") return "---";
    if (node.dataset.kind === "code" || node.nodeName === "PRE") {
      var lang = node.dataset.lang || "";
      return "```" + lang + "\n" + serializeCode(node) + "\n```";
    }
    if (node.dataset.kind === "ul" || node.nodeName === "UL" || node.dataset.kind === "ol" || node.nodeName === "OL") {
      var ordered = node.dataset.kind === "ol" || node.nodeName === "OL";
      var lines = [];
      var n = 1;
      Array.prototype.forEach.call(node.children, function (li) {
        if (li.nodeName !== "LI") return;
        var item = oneLine(serializeInline(li));
        if (!item) return;
        lines.push(ordered ? n + ". " + item : "- " + item);
        n += 1;
      });
      return lines.join("\n");
    }
    if (node.dataset.kind === "q" || node.nodeName === "BLOCKQUOTE") {
      var quote = serializeInline(node).replace(/\s+$/g, "").replace(/^\s+/g, "");
      if (!quote) return "";
      return quote.split("\n").map(function (line) { return "> " + line; }).join("\n");
    }
    var text = serializeInline(node).replace(/\s+$/g, "").replace(/^[ \t\r\n\u00a0]+/g, "");
    if (!text) return "";
    if (node.dataset.kind === "h" || /^H[1-6]$/.test(node.nodeName)) {
      var level = parseInt(node.dataset.level || node.nodeName.slice(1), 10) || 1;
      if (level < 1) level = 1;
      if (level > 6) level = 6;
      return Array(level + 1).join("#") + " " + text.replace(/\n+/g, " ");
    }
    return text;
  }

  function serialize(flow) {
    var parts = [];
    Array.prototype.forEach.call(flow.children, function (child) {
      var block = serializeBlock(child);
      if (block) parts.push(block);
    });
    return parts.join("\n\n").replace(/\u00a0/g, " ");
  }

  // RDM_RELLINK 20261130: a click on a relative link in the page never navigates the rom frame
  // (or the Surface around it). The rom stays put and hears "med-link" with the href instead.
  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("click", function (e) {
      var t = e.target;
      var a = t && t.closest ? t.closest("a[href]") : null;
      if (!a || !a.closest(".flow")) return;
      var href = a.getAttribute("href") || "";
      if (isOutsideHref(href)) return;
      e.preventDefault();
      if (typeof CustomEvent === "function") {
        document.dispatchEvent(new CustomEvent("med-link", { detail: { href: href } }));
      }
    }, true);
  }

  window.MED = {
    safeHref: safeHref,
    make: make,
    makeLi: makeLi,
    fill: fill,
    render: render,
    serialize: serialize
  };
})();
