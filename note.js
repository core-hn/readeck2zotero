/* Readeck2Zotero — construction et actualisation des notes Zotero.
 * Aucun accès à Zotero ni au réseau ; seul DOMParser est requis. */

// ── Construction (format B — prise de notes académique) ───────────────────────

function buildNote(annotations, itemTitle, readeckUrl, bookmarkNote) {
  var today = new Date().toLocaleDateString(t("_dateTag"));
  var parts = [];

  parts.push('<h2>' + esc(itemTitle) + '</h2>');
  parts.push(
    '<p style="color:#666;font-size:0.9em;">' +
    '<a href="' + esc(readeckUrl) + '">' + esc(t("note.readOn")) + '</a>' +
    ' &nbsp;&middot;&nbsp; ' + esc(t("note.importedOn", { date: today })) +
    '</p>'
  );
  parts.push('<hr/>');

  if (bookmarkNote) {
    parts.push('<h3>' + esc(t("note.readingNote")) + '</h3>');
    parts.push(readingNoteHtml(bookmarkNote));
    if (annotations.length) parts.push('<hr/>');
  }

  parts.push(annotations.map(annotationHtml).join('\n' + ANNOTATION_SEP + '\n'));
  return parts.join('\n');
}

var ANNOTATION_SEP = '<hr style="border:none;border-top:1px solid #e0e0e0;margin:10px 0;"/>';

// Note de lecture globale du bookmark (texte brut côté Readeck)
function readingNoteHtml(bookmarkNote) {
  return bookmarkNote.split(/\r?\n\s*\r?\n/)
    .filter(function(p) { return p.trim(); })
    .map(function(p) { return '<p>' + esc(p.trim()).replace(/\r?\n/g, '<br/>') + '</p>'; })
    .join('\n');
}

function annotationHtml(ann, i) {
  var para = extractPara(ann.start_selector) || String(i + 1);
  var color = ann.color || "yellow";
  var parts = [];

  // Référence §chemin¶N ■ «incipit»
  var inc = incipit(ann.text, 40);
  parts.push(
    '<p style="margin:0 0 5px;">' +
    '<strong>[&sect;' + para + ']</strong>' +
    ' <span style="color:' + colorToDot(color) + ';font-size:1em;" title="' + esc(color) + '">■</span>' +
    (inc ? ' <em style="color:#888;font-weight:normal;">&laquo;' + esc(inc) + '&raquo;</em>' : '') +
    '</p>'
  );
  if (ann.text) parts.push(quoteHtml(ann.text, color));
  if (ann.note) parts.push(commentHtml(ann.note));
  return parts.join('\n');
}

function quoteHtml(text, color) {
  return '<blockquote style="' +
    'margin:0 0 5px 0;padding:6px 12px;' +
    'border-left:4px solid ' + colorToBorder(color) + ';' +
    'background:#fafafa;font-style:normal;' +
    '">' + esc(text) + '</blockquote>';
}

function commentHtml(text) {
  return '<p style="margin:0 0 2px 4px;color:#444;font-style:italic;">→ ' + esc(text) + '</p>';
}

function sortAnnotations(annotations) {
  return annotations.slice().sort(function(a, b) {
    var ra = selectorRank(a.start_selector) * 1000000 + (a.start_offset || 0);
    var rb = selectorRank(b.start_selector) * 1000000 + (b.start_offset || 0);
    return ra - rb;
  });
}

// ── Actualisation d'une note existante ────────────────────────────────────────
//
// On n'écrit jamais par-dessus la note entière : l'utilisatrice a pu l'annoter.
// Seuls les éléments absents sont insérés, à leur place. Un passage présent mais
// différent n'est remplacé que si rien n'est perdu (le nouveau texte contient
// l'ancien), sauf accord explicite (replaceDiffering).

function noteRefersToBookmark(html, bookmarkId) {
  var re = new RegExp("/bookmarks/" + bookmarkId.replace(/[^\w-]/g, "") + "(?![\\w-])");
  return re.test(html);
}

/**
 * Retourne { html, changed, added: [annotation], completed: [{ what, after }],
 *            differing: [{ what, before, after }], matched }
 *   added     : annotations absentes de la note
 *   completed : commentaires ou note de lecture ajoutés ou prolongés
 *   differing : passages dont la version Zotero serait perdue en cas de remplacement
 */
function updateNote(html, annotations, bookmarkNote, replaceDiffering) {
  var doc = new DOMParser().parseFromString(html, "text/html");
  var root = doc.body;
  // Zotero enveloppe le contenu dans un <div data-schema-version>
  while (root.children.length === 1 && root.firstElementChild.localName === "div") root = root.firstElementChild;

  var res = { added: [], completed: [], differing: [], matched: 0 };

  function make(markup) {
    var tmp = new DOMParser().parseFromString(markup, "text/html");
    return Array.from(tmp.body.children).map(function(el) { return doc.importNode(el, true); });
  }
  function insertAfter(ref, nodes) {
    nodes.forEach(function(n) { ref.after(n); ref = n; });
    return ref;
  }

  // Confronte un texte Zotero à sa version Readeck ; write() applique la version Readeck
  function reconcile(what, before, after, write, alwaysAsk) {
    var b = squash(before), a = squash(after);
    if (b === a) return;
    if (!alwaysAsk) {
      if (b && b.includes(a)) return;   // prolongé à la main dans Zotero : on n'y touche pas
      if (a.includes(b)) { res.completed.push({ what: what, after: after }); write(); return; }
    }
    res.differing.push({ what: what, before: before.trim(), after: after });
    if (replaceDiffering) write();
  }

  // ── Annotations ──
  var blocks = parseBlocks(root);
  var sorted = annotations;
  var found = new Map();

  function claim(test) {
    sorted.forEach(function(ann) {
      if (found.has(ann)) return;
      var block = blocks.find(function(b) { return !b.taken && test(ann, b); });
      if (block) { block.taken = true; found.set(ann, block); }
    });
  }
  // Même citation, sinon même incipit (surlignage étendu, ou citation retouchée dans Zotero)
  claim(function(ann, b) { return ann.text && b.quote && squash(b.quote.textContent) === squash(ann.text); });
  claim(function(ann, b) { return ann.text && b.incipit && b.incipit === squash(incipit(ann.text, 40)); });
  // Annotation sans texte : seule la référence permet de la reconnaître
  claim(function(ann, b) {
    return !ann.text && !b.quote && b.ref && squash(b.ref.textContent).startsWith("[§" + extractPara(ann.start_selector) + "]");
  });
  res.matched = found.size;

  var cursor = null;
  sorted.forEach(function(ann, i) {
    var block = found.get(ann);
    if (block) {
      if (block.quote && ann.text) {
        reconcile(t("note.quote"), block.quote.textContent, ann.text, function() {
          var fresh = make(quoteHtml(ann.text, ann.color || "yellow"))[0];
          block.quote.replaceWith(fresh);
          block.quote = fresh;
          if (block.ref) {
            var em = block.ref.querySelector("em");
            if (em) em.textContent = "«" + incipit(ann.text, 40) + "»";
          }
        }, true);
      }
      if (ann.note) {
        var same = block.comments.some(function(c) { return squash(commentText(c)).includes(squash(ann.note)); });
        if (!same) {
          var old = block.comments[0];
          reconcile(t("note.comment"), old ? commentText(old) : "", ann.note, function() {
            var fresh = make(commentHtml(ann.note))[0];
            if (old) old.replaceWith(fresh);
            else (block.quote || block.ref).after(fresh);
          });
        }
      }
      cursor = blockEnd(block.quote || block.ref);
      return;
    }

    res.added.push(ann);
    var nodes = make(annotationHtml(ann, i));
    if (cursor) {
      cursor = insertAfter(cursor, make(ANNOTATION_SEP).concat(nodes));
      return;
    }
    // Avant la première annotation déjà présente qui suit dans l'article
    var next = null;
    for (var j = i + 1; j < sorted.length && !next; j++) next = found.get(sorted[j]) || null;
    var anchor = next && (next.ref || next.quote);
    if (anchor) {
      nodes.concat(make(ANNOTATION_SEP)).forEach(function(n) { anchor.before(n); });
    } else {
      var last = root.lastElementChild;
      if (last && last.localName !== "hr") root.append(make("<hr/>")[0]);
      nodes.forEach(function(n) { root.append(n); });
    }
    cursor = nodes[nodes.length - 1];
  });

  // ── Note de lecture ──
  if (bookmarkNote) {
    var heading = Array.from(root.children).find(function(el) {
      // Titre reconnu dans toutes les langues : les notes déjà importées restent actualisables
      return /^h[1-6]$/.test(el.localName) && allT("note.readingNote").some(function(s) {
        return squash(s) === squash(el.textContent);
      });
    });
    if (heading) {
      var body = [];
      for (var el = heading.nextElementSibling; el && !isBoundary(el); el = el.nextElementSibling) body.push(el);
      reconcile(t("note.readingNote"), body.map(blockText).join("\n\n"), bookmarkNote, function() {
        body.forEach(function(n) { n.remove(); });
        insertAfter(heading, make(readingNoteHtml(bookmarkNote)));
      });
    } else {
      res.completed.push({ what: t("note.readingNote"), after: bookmarkNote });
      var fresh = make("<h3>" + esc(t("note.readingNote")) + "</h3>" + readingNoteHtml(bookmarkNote) + "<hr/>");
      var header = headerLine(root);
      var at = header && header.nextElementSibling && header.nextElementSibling.localName === "hr"
        ? header.nextElementSibling : header;
      if (at) insertAfter(at, fresh);
      else root.prepend.apply(root, fresh);
    }
  }

  res.changed = res.added.length > 0 || res.completed.length > 0 ||
    (!!replaceDiffering && res.differing.length > 0);
  if (res.changed) stampUpdate(root);
  res.html = res.changed ? doc.body.innerHTML : html;
  return res;
}

/** Repère les annotations déjà présentes : ligne de référence, citation, commentaires « → ». */
function parseBlocks(root) {
  var blocks = [], owned = new Set();
  Array.from(root.children).forEach(function(el) {
    var block = null;
    if (isRefLine(el)) {
      var inc = el.textContent.match(/«([\s\S]*)»/);
      block = { ref: el, quote: null, comments: [], incipit: inc ? squash(inc[1]) : "" };
      var next = el.nextElementSibling;
      if (next && next.localName === "blockquote") { block.quote = next; owned.add(next); }
    } else if (el.localName === "blockquote" && !owned.has(el)) {
      block = { ref: null, quote: el, comments: [], incipit: "" };
    }
    if (!block) return;
    for (var n = (block.quote || block.ref).nextElementSibling; n && !isBoundary(n); n = n.nextElementSibling) {
      if (/^\s*→/.test(n.textContent)) block.comments.push(n);
    }
    blocks.push(block);
  });
  return blocks;
}

function isRefLine(el) {
  return el.localName === "p" && /^\s*\[§[^\]]*\]/.test(el.textContent);
}

function isBoundary(el) {
  return /^(hr|h[1-6]|blockquote)$/.test(el.localName) || isRefLine(el);
}

// Dernier élément rattaché à une annotation, remarques personnelles comprises
function blockEnd(el) {
  while (el.nextElementSibling && !isBoundary(el.nextElementSibling)) el = el.nextElementSibling;
  return el;
}

function commentText(el) {
  return el.textContent.replace(/^\s*→\s*/, "");
}

function blockText(el) {
  var copy = el.cloneNode(true);
  copy.querySelectorAll("br").forEach(function(br) { br.replaceWith("\n"); });
  return copy.textContent;
}

function headerLine(root) {
  return Array.from(root.children).find(function(el) {
    return el.localName === "p" && el.querySelector('a[href*="/bookmarks/"]');
  }) || null;
}

function stampUpdate(root) {
  var line = headerLine(root);
  if (!line) return;
  var mark = " · " + t("note.updatedOn") + " " + new Date().toLocaleDateString(t("_dateTag"));
  var oldMark = new RegExp("\\s*·\\s*(?:" + allT("note.updatedOn").map(escRe).join("|") + ") [\\d\\/.]+\\s*$");
  // L'éditeur de Zotero peut avoir enveloppé la ligne dans un <span>
  var last = line;
  while (last.lastChild && last.localName !== "a") last = last.lastChild;
  if (last.nodeType === 3) {
    last.data = last.data.replace(oldMark, "") + mark;
  } else {
    line.append(mark);
  }
}

// L'éditeur de Zotero remanie les espaces : on compare sans eux
function squash(s) {
  return String(s || "").normalize("NFC").replace(/[\s­​-‍⁠\u0000-\u001f\u007f]+/g, "");
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function selectorRank(selector) {
  if (!selector) return 0;
  var rank = 0, re = /\[(\d+)\]/g, m;
  while ((m = re.exec(selector)) !== null) rank = rank * 1000 + parseInt(m[1], 10);
  return rank;
}

function extractPara(selector) {
  if (!selector) return "";
  // Chemin condensé : indices des sections + paragraphe ex: 3.2¶2
  var sections = [];
  var re = /section\[(\d+)\]/g, m;
  while ((m = re.exec(selector)) !== null) sections.push(m[1]);
  var para = selector.match(/p\[(\d+)\][^/]*$/);
  var ref = sections.length ? sections.join(".") : "";
  if (para) ref += (ref ? "¶" : "") + para[1];
  return ref || "";
}

function incipit(text, maxChars) {
  if (!text) return "";
  var t = text.trim();
  if (t.length <= maxChars) return t;
  // Coupe au dernier espace avant maxChars
  var cut = t.lastIndexOf(" ", maxChars);
  return t.slice(0, cut > 0 ? cut : maxChars) + "…";
}

function colorToDot(color) {
  return { yellow: "#F9A825", red: "#E53935", blue: "#1E88E5", green: "#43A047" }[color] || "#999";
}

function colorToBorder(color) {
  return { yellow: "#FDD835", red: "#EF9A9A", blue: "#90CAF9", green: "#A5D6A7" }[color] || "#ddd";
}

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
