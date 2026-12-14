/* Readeck2Zotero — fenêtre de scan : rapproche la bibliothèque de Readeck,
 * montre ce qui serait importé, et n'écrit que les lignes cochées.
 * Principe d'ensemble inspiré de StorScan (Brian J. Griffith) : tout voir avant, tout pouvoir annuler. */

var scanWindow = null;

var MATCH_LABELS = {
  id:      "Déjà lié",
  url:     "Même URL",
  doi:     "Même DOI",
  title:   "Même titre",
  partial: "Titre proche"
};

// Ordre des onglets. « actionable » : lignes que l'on peut cocher.
var SCAN_STATES = [
  { id: "new",      label: "À importer",     actionable: true },
  { id: "update",   label: "À actualiser",   actionable: true },
  { id: "uptodate", label: "À jour" },
  { id: "empty",    label: "Sans annotation" },
  { id: "error",    label: "Erreurs" },
  { id: "recommend", label: "Recommandations" }   // bookmarks absents de Zotero
];

// Recommandations affichées d'un coup ; la suite vient à la demande
var RECOMMEND_PAGE = 200;

// Tracés 16×16 dans l'esprit des icônes de Readeck. « fill » : forme pleine, sinon trait.
var STATUS_ICONS = {
  circle:  { d: "M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2z" },
  check:   { d: "M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2zM5.2 8.2l2 2 3.6-4" },
  heart:   { d: "M8 13.6C3.9 10.4 2 8.3 2 5.9A3.2 3.2 0 0 1 8 4.3a3.2 3.2 0 0 1 6 1.6c0 2.4-1.9 4.5-6 7.7z", fill: true },
  archive: { d: "M2 3h12v3H2zM3 6v7h10V6M6.3 8.7h3.4" }
};

/** Statuts d'un bookmark. Un champ absent de la réponse du serveur n'est pas deviné. */
function bookmarkStatuses(bookmark) {
  var statuses = [], progress = bookmark.read_progress;
  if (typeof progress === "number") {
    if (progress >= 100) statuses.push({ id: "read", icon: "check", label: "Lu" });
    else if (progress > 0) statuses.push({ id: "reading", icon: "circle", label: "En cours, " + progress + " %", progress: progress });
    else statuses.push({ id: "unread", icon: "circle", label: "Non lu" });
  }
  if (bookmark.is_marked) statuses.push({ id: "favorite", icon: "heart", label: "Favori" });
  if (bookmark.is_archived) statuses.push({ id: "archived", icon: "archive", label: "Archivé" });
  return statuses;
}

function openScanWindow(mainWin) {
  if (scanWindow && !scanWindow.closed) { scanWindow.focus(); return; }
  var conn = getConnection(mainWin);
  if (!conn) return;

  var win = mainWin.openDialog("about:blank", "_blank", "chrome,resizable,centerscreen,dialog=no,width=980,height=720", null);
  scanWindow = win;
  var started = false;
  function start() {
    if (started) return;
    started = true;
    new ScanView(win, mainWin, conn);
  }
  if (win.document.readyState === "complete" && win.document.body) start();
  else win.addEventListener("load", start, { once: true });
}

function closeScanWindow() {
  if (scanWindow && !scanWindow.closed) scanWindow.close();
  scanWindow = null;
}

// ── Collecte ──────────────────────────────────────────────────────────────────

/** Items et bibliothèques proposés au scan, d'après ce qui est sélectionné dans Zotero. */
function listScopes(mainWin) {
  var scopes = [];
  var pane = mainWin.ZoteroPane;

  var selected = [];
  try {
    selected = pane.getSelectedItems().map(function(i) { return i.isRegularItem() ? i : i.parentItem; })
      .filter(function(i, n, all) { return i && i.isRegularItem() && all.indexOf(i) === n; });
  } catch(e) { Zotero.logError(e); }

  var collections = [];
  try {
    collections = pane.getSelectedCollections ? pane.getSelectedCollections()
      : [pane.getSelectedCollection()].filter(Boolean);
  } catch(e) { Zotero.logError(e); }

  Zotero.Libraries.getAll().forEach(function(lib) {
    if (!lib.editable || (lib.libraryType !== "user" && lib.libraryType !== "group")) return;
    scopes.push({
      id: "lib-" + lib.libraryID,
      label: "Bibliothèque : " + lib.name,
      getItems: function() { return Zotero.Items.getAll(lib.libraryID, true, false); }
    });
  });
  collections.forEach(function(col) {
    scopes.push({
      id: "col-" + col.id,
      label: "Collection : " + col.name + " (sous-collections comprises)",
      getItems: function() {
        var ids = col.getDescendents(false, "item").map(function(d) { return d.id; });
        return Zotero.Items.getAsync(Array.from(new Set(ids)));
      }
    });
  });
  if (selected.length) {
    scopes.push({
      id: "sel",
      label: "Sélection : " + selected.length + " item(s)",
      getItems: async function() { return selected; }
    });
  }
  return scopes;
}

function itemMatchInfo(item) {
  var extra = item.getField("extra") || "";
  var extraDoi = extra.match(/^DOI:\s*(\S+)/im);
  return {
    readeckId: getReadeckIdFromExtra(item),
    url:   item.getField("url"),
    doi:   item.getField("DOI") || (extraDoi ? extraDoi[1] : ""),
    title: item.getField("title")
  };
}

/** Une ligne par paire item/bookmark ; les titres partagés par plusieurs items deviennent incertains. */
async function matchLibrary(items, bookmarks, checkpoint) {
  var index = buildBookmarkIndex(bookmarks);
  var rows = [];
  for (var i = 0; i < items.length; i++) {
    if (i % 50 === 0) await checkpoint(i);
    var match = matchItem(itemMatchInfo(items[i]), index);
    if (!match) continue;
    if (!match.bookmarks.length) {
      rows.push({ item: items[i], match: match, bookmark: null, sure: false, state: "error",
        error: "Le bookmark lié à cet item n'existe plus dans Readeck, et aucun autre ne lui correspond." });
    }
    match.bookmarks.forEach(function(b) {
      rows.push({ item: items[i], match: match, bookmark: b, sure: match.sure });
    });
  }

  var perBookmark = new Map();
  rows.forEach(function(r) {
    if (r.bookmark) perBookmark.set(r.bookmark.id, (perBookmark.get(r.bookmark.id) || 0) + 1);
  });
  rows.forEach(function(r) {
    if (r.match.kind === "title" && perBookmark.get(r.bookmark.id) > 1) r.sure = false;
  });
  return rows;
}

/** Items de toutes les bibliothèques modifiables, hors de ceux déjà comparés. */
async function listOtherItems(scopes, known) {
  var ids = new Set(known.map(function(i) { return i.id; })), others = [];
  for (let scope of scopes.filter(function(s) { return s.id.startsWith("lib-"); })) {
    (await scope.getItems()).forEach(function(i) {
      if (i.isRegularItem() && !i.deleted && !ids.has(i.id)) others.push(i);
    });
  }
  await Zotero.Items.loadDataTypes(others, ["itemData"]);
  return others;
}

/** Bookmarks sans équivalent dans Zotero, les plus récents d'abord. Un titre proche est seulement signalé. */
function listRecommendations(bookmarks, rows) {
  var present = new Set(), maybe = new Map();
  rows.forEach(function(r) {
    if (!r.bookmark) return;
    if (r.match.kind === "partial") maybe.set(r.bookmark.id, r.item);
    else present.add(r.bookmark.id);
  });
  return bookmarks
    .filter(function(b) { return !b.is_deleted && !present.has(b.id); })
    .sort(function(a, b) { return String(b.created || "").localeCompare(String(a.created || "")); })
    .map(function(b) { return { bookmark: b, state: "recommend", checked: false, maybe: maybe.get(b.id) || null }; });
}

function matchesFilters(bookmark, f) {
  var progress = bookmark.read_progress;
  if (f.favorite && !bookmark.is_marked) return false;
  if (f.read === "unread" && progress !== 0) return false;
  if (f.read === "reading" && !(progress > 0 && progress < 100)) return false;
  if (f.read === "read" && !(progress >= 100)) return false;
  if (f.archived === "no" && bookmark.is_archived) return false;
  if (f.archived === "yes" && !bookmark.is_archived) return false;
  if (f.tag && !(bookmark.labels || []).includes(f.tag)) return false;
  if (f.text) {
    var text = normalizeTitle([bookmark.title, bookmark.site_name, bookmark.url].concat(bookmark.authors || []).join(" "));
    return normalizeTitle(f.text).split(" ").every(function(word) { return text.includes(word); });
  }
  return true;
}

/** Applique fn à chaque élément, « size » à la fois. */
async function runPool(list, size, fn) {
  var next = 0;
  async function worker() {
    while (next < list.length) await fn(list[next++]);
  }
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, worker));
}

/** Détermine l'état d'une ligne à partir du contenu Readeck et de la note Zotero existante. */
async function evaluateRow(row, content) {
  row.content = content;
  if (!content.annotations.length && !content.bookmarkNote) { row.state = "empty"; return; }

  row.plan = await planImport(row.item, row.bookmark.id, content, false);
  var update = row.plan.update;
  if (!row.plan.note) row.state = "new";
  else if (update.changed || update.differing.length) row.state = "update";
  else row.state = "uptodate";

  row.replace = false;
  // Coché d'office seulement si la correspondance est sûre et que rien ne serait perdu
  row.checked = row.sure && (row.state === "new" || (row.state === "update" && update.changed));
}

// ── Fenêtre ───────────────────────────────────────────────────────────────────

var SCAN_CSS = `
  :root { color-scheme: light dark;
    --bg:#fff; --panel:#f5f6f7; --line:#dcdfe2; --text:#1f2326; --dim:#656c72;
    --accent:#096f86; --on-accent:#fff; --warn:#8a5300; --warn-bg:#fff3dc; --err:#b3261e; }
  @media (prefers-color-scheme: dark) { :root {
    --bg:#1e2022; --panel:#282b2e; --line:#3d4145; --text:#e6e8ea; --dim:#a0a7ad;
    --accent:#46bbd6; --on-accent:#0c2227; --warn:#fbce55; --warn-bg:#3a3220; --err:#ff8a80; } }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; background: var(--bg); color: var(--text);
    font: 13px/1.45 system-ui, sans-serif; }
  header, footer { flex: none; display: flex; align-items: center; gap: 8px; padding: 12px 16px; background: var(--panel); }
  header { border-bottom: 1px solid var(--line); }
  footer { border-top: 1px solid var(--line); }
  .grow { flex: 1; min-width: 0; }
  button { font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--line);
    border-radius: 6px; padding: 5px 12px; }
  .dd { position: relative; display: inline-block; }
  .dd > button { display: flex; align-items: center; gap: 8px; max-width: 460px; padding-right: 10px; }
  .dd > button::after { content: ""; flex: none; width: 5px; height: 5px; margin-top: -3px; color: var(--dim);
    border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
  .dd > button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dd-list { position: absolute; z-index: 2; top: calc(100% + 3px); left: 0; min-width: 100%; width: max-content; max-width: 460px;
    max-height: 320px; overflow: auto; padding: 4px 0; background: var(--bg); border: 1px solid var(--line); border-radius: 6px;
    box-shadow: 0 4px 14px rgb(0 0 0 / .18); }
  .dd-list div { padding: 4px 12px; overflow-wrap: anywhere; }
  .dd-list div[aria-selected="true"] { font-weight: 600; }
  .dd-list div.active { background: var(--accent); color: var(--on-accent); }
  button:hover:not(:disabled) { border-color: var(--accent); }
  button:disabled { opacity: .45; }
  button.primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); font-weight: 600; }
  button.link { border: 0; background: none; padding: 0; color: var(--accent); }
  button.link:hover { text-decoration: underline; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  #status { flex: none; padding: 8px 16px; color: var(--dim); }
  #status.warn { color: var(--warn); background: var(--warn-bg); }
  progress { width: 100%; height: 6px; display: block; accent-color: var(--accent); }
  #tabs { flex: none; display: flex; gap: 4px; padding: 4px 16px 8px; border-bottom: 1px solid var(--line); }
  #tabs button { border-color: transparent; background: none; }
  #tabs button[aria-pressed="true"] { background: var(--panel); border-color: var(--line); font-weight: 600; }
  main { flex: 1; overflow: auto; }
  .blank { padding: 48px 24px; text-align: center; color: var(--dim); max-width: 60ch; margin: 0 auto; }
  .row { display: grid; grid-template-columns: 20px 1fr auto; gap: 2px 10px; padding: 10px 16px; border-bottom: 1px solid var(--line); }
  .row input[type=checkbox] { align-self: start; margin: 3px 0 0; accent-color: var(--accent); }
  .title { font-weight: 600; overflow-wrap: anywhere; }
  .dim { color: var(--dim); overflow-wrap: anywhere; }
  .right { text-align: right; white-space: nowrap; }
  .badge { display: inline-block; border: 1px solid var(--line); border-radius: 10px; padding: 0 8px; font-size: 12px; color: var(--dim); }
  .badge.warn { color: var(--warn); background: var(--warn-bg); border-color: transparent; }
  .err { color: var(--err); }
  .actions { display: flex; flex-wrap: wrap; gap: 2px 14px; margin-top: 4px; }
  .tags { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; margin-top: 4px; }
  .tag { display: inline-flex; align-items: center; gap: 5px; background: var(--panel); border: 1px solid var(--line);
    border-radius: 4px; padding: 0 6px; font-size: 12px; overflow-wrap: anywhere; }
  .statuses { display: flex; justify-content: flex-end; gap: 12px; margin-top: 4px; }
  .status { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--dim); white-space: nowrap; }
  .status svg { width: 14px; height: 14px; }
  .status.read, .status.reading { color: var(--accent); }
  .status.favorite svg { color: var(--err); }
  .tag button { border: 0; background: none; padding: 0 2px; color: var(--dim); }
  .tag button:hover { color: var(--err); }
  #tagbar { flex: none; display: flex; align-items: center; gap: 8px; padding: 8px 16px; border-bottom: 1px solid var(--line); }
  #filters { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 8px 16px; border-bottom: 1px solid var(--line); }
  #filters input[type=search] { font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--line);
    border-radius: 6px; padding: 5px 8px; width: 200px; }
  #filters .dd > button { max-width: 200px; }
  #filters label { display: inline-flex; align-items: center; gap: 6px; }
  #filters input[type=checkbox] { margin: 0; accent-color: var(--accent); }
  #filters p { flex-basis: 100%; margin: 0; }
  .more { padding: 14px; text-align: center; }
  #tagbar .field { position: relative; }
  #tagbar input { font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--line);
    border-radius: 6px; padding: 5px 8px; width: 300px; }
  #tag-list { position: absolute; z-index: 1; top: calc(100% + 3px); left: 0; min-width: 100%; max-width: 480px; max-height: 260px;
    overflow: auto; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; box-shadow: 0 4px 14px rgb(0 0 0 / .18); }
  #tag-list div { display: flex; align-items: center; gap: 6px; padding: 4px 10px; overflow-wrap: anywhere; }
  #tag-list div[aria-selected="true"] { background: var(--accent); color: var(--on-accent); }
  .replace { display: flex; gap: 6px; margin-top: 4px; color: var(--warn); }
  .details { grid-column: 2 / -1; margin-top: 8px; padding: 4px 12px; background: var(--panel); border-radius: 6px; }
  .change { padding: 8px 0; overflow-wrap: anywhere; white-space: pre-wrap; user-select: text; }
  .change + .change { border-top: 1px solid var(--line); }
  .change .what { font-weight: 600; }
  .quote { border-left: 4px solid var(--line); padding-left: 10px; }
`;

/**
 * Menu déroulant. Un <select> HTML s'affiche dans cette fenêtre, mais sa liste ne s'ouvre pas au clic
 * (constaté sous Zotero 10) : d'où ce composant, entièrement dessiné dans la page.
 */
class Dropdown {
  constructor(view, label, onchange) {
    this.view = view;
    this.onchange = onchange;
    this.options = [];
    this._value = "";
    this.textEl = view.h("span");
    this.button = view.h("button", { type: "button", "aria-haspopup": "listbox", "aria-expanded": "false",
      onclick: () => this.isOpen() ? this.close() : this.open(),
      onkeydown: e => this.onKey(e),
      onblur: () => this.close() }, this.textEl);
    // mousedown sans effet par défaut : le bouton garde le focus pendant le choix
    this.list = view.h("div", { class: "dd-list", role: "listbox", "aria-label": label, hidden: true,
      onmousedown: e => e.preventDefault() });
    this.label = label;
    this.el = view.h("div", { class: "dd" }, this.button, this.list);
    view.doc.addEventListener("mousedown", e => { if (!this.el.contains(e.target)) this.close(); });
  }

  get value() { return this._value; }
  set value(value) { this._value = value; this.renderText(); }

  set disabled(disabled) { this.button.disabled = disabled; if (disabled) this.close(); }

  /** options : [[valeur, texte]]. Garde la valeur courante si elle existe encore, sinon prend la première. */
  setOptions(options) {
    if (JSON.stringify(options) === JSON.stringify(this.options)) return;
    this.close();
    this.options = options;
    if (!options.some(o => o[0] === this._value)) this._value = options.length ? options[0][0] : "";
    this.renderText();
  }

  renderText() {
    var current = this.options.find(o => o[0] === this._value);
    this.textEl.textContent = current ? current[1] : "";
    this.button.setAttribute("aria-label", this.label + " : " + this.textEl.textContent);
  }

  isOpen() { return !this.list.hidden; }

  open() {
    if (!this.options.length) return;
    this.button.focus();   // sur macOS, cliquer un bouton ne lui donne pas le focus
    this.list.replaceChildren(...this.options.map(([value, text], i) => this.view.h("div", {
      role: "option", "aria-selected": String(value === this._value), text: text,
      onmousemove: () => this.setActive(i),
      onclick: () => this.choose(i)
    })));
    this.list.hidden = false;
    this.button.setAttribute("aria-expanded", "true");
    // Reste dans la fenêtre
    this.list.style.left = "0";
    var win = this.view.win, box = this.list.getBoundingClientRect();
    this.list.style.left = Math.min(0, win.innerWidth - 8 - box.right) + "px";
    this.list.style.maxHeight = Math.max(80, Math.min(320, win.innerHeight - 8 - box.top)) + "px";
    this.setActive(Math.max(0, this.options.findIndex(o => o[0] === this._value)), true);
  }

  close() {
    if (!this.isOpen()) return;
    this.list.hidden = true;
    this.list.replaceChildren();
    this.button.setAttribute("aria-expanded", "false");
  }

  setActive(i, scroll) {
    if (this.list.children[this.active]) this.list.children[this.active].classList.remove("active");
    this.active = i;
    this.list.children[i].classList.add("active");
    if (scroll) this.list.children[i].scrollIntoView({ block: "nearest" });
  }

  choose(i) {
    var value = this.options[i][0], changed = value !== this._value;
    this.close();
    this.value = value;
    if (changed && this.onchange) this.onchange(value);
  }

  onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var last = this.options.length - 1;
    if (!this.isOpen()) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); this.open(); }
      return;   // Entrée et Espace cliquent déjà le bouton
    }
    if (e.key === "ArrowDown") this.setActive(Math.min(last, this.active + 1), true);
    else if (e.key === "ArrowUp") this.setActive(Math.max(0, this.active - 1), true);
    else if (e.key === "Home") this.setActive(0, true);
    else if (e.key === "End") this.setActive(last, true);
    else if (e.key === "Enter" || e.key === " ") this.choose(this.active);
    else if (e.key === "Escape") this.close();
    else if (e.key.length === 1) {
      // Lettre : option suivante qui commence par elle
      var starts = i => normalizeTitle(this.options[i][1]).startsWith(normalizeTitle(e.key) || "\0");
      var order = this.options.map((_, n) => (this.active + 1 + n) % this.options.length);
      var hit = order.find(starts);
      if (hit !== undefined) this.setActive(hit, true);
    } else return;
    e.preventDefault();
  }
}

class ScanView {
  constructor(win, mainWin, conn) {
    this.win = win;
    this.doc = win.document;
    this.mainWin = mainWin;
    this.conn = conn;
    this.rows = [];
    this.recs = [];          // bookmarks absents de Zotero
    this.filters = { text: "", favorite: true, read: "", archived: "", noted: "", tag: "" };
    this.recLimit = RECOMMEND_PAGE;
    this.toCount = [];       // recommandations affichées dont le nombre d'annotations manque
    this.counters = 0;       // requêtes de comptage en cours
    this.tab = "new";
    this.task = null;        // { cancelled } pendant un scan ou un import
    this.lastImport = [];    // pour « Annuler le dernier import »
    this.knownTags = [];     // [{ name, count }] : étiquettes Readeck, pour compléter la saisie
    this.lastTagged = null;  // { name, bookmarks } pour « Annuler le tag »
    this.build();
    win.addEventListener("unload", () => {
      if (this.task) this.task.cancelled = true;
      if (scanWindow === win) scanWindow = null;
    });
    win.addEventListener("focus", () => { if (!this.task) this.refreshScopes(); });
  }

  // Petit constructeur d'éléments : le texte passe toujours par textContent
  h(tag, props, ...children) {
    var el = this.doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === "text") el.textContent = v;
      else if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (typeof v === "boolean") el[k] = v;
      else el.setAttribute(k, v);
    });
    children.flat().forEach(c => { if (c) el.append(c); });
    return el;
  }

  build() {
    var { doc } = this;
    doc.title = "Readeck2Zotero — Scanner la bibliothèque";
    doc.documentElement.setAttribute("lang", "fr");
    doc.head.append(this.h("style", { text: SCAN_CSS }));

    this.scopeDd  = new Dropdown(this, "Que scanner ?");
    this.scanBtn  = this.h("button", { class: "primary", onclick: () => this.task ? this.stop() : this.scan() });
    this.statusEl = this.h("div", { id: "status", role: "status", "aria-live": "polite" });
    this.barEl    = this.h("progress", { max: "1", value: "0", hidden: true, "aria-label": "Progression" });
    this.tabsEl   = this.h("div", { id: "tabs" });
    this.listEl   = this.h("main");
    this.allBtn   = this.h("button", { onclick: () => this.toggleAll() });
    this.undoBtn  = this.h("button", { text: "Annuler le dernier import", onclick: () => this.undo() });
    this.applyBtn = this.h("button", { class: "primary", onclick: () => this.apply() });

    doc.body.append(
      this.h("header", null, this.scopeDd.el, this.h("span", { class: "grow" }), this.scanBtn),
      this.barEl, this.statusEl, this.tabsEl, this.buildFilterBar(), this.buildTagBar(), this.listEl,
      this.h("footer", null, this.allBtn, this.h("span", { class: "grow" }), this.undoBtn, this.applyBtn)
    );
    this.refreshScopes();
    this.setStatus("");
    this.render();
  }

  refreshScopes() {
    this.scopes = listScopes(this.mainWin);
    this.scopeDd.setOptions(this.scopes.map(s => [s.id, s.label]));
  }

  setStatus(text, warn) {
    this.statusEl.textContent = text;
    this.statusEl.className = warn ? "warn" : "";
    this.statusEl.hidden = !text;
  }

  setProgress(text, done, total) {
    this.setStatus(text);
    if (total) { this.barEl.max = total; this.barEl.value = done; }
    else this.barEl.removeAttribute("value");
  }

  stop() {
    if (this.task) this.task.cancelled = true;
    this.scanBtn.disabled = true;
  }

  /** Exécute une tâche longue : une seule à la fois, interruptible, erreurs affichées dans la fenêtre. */
  async runTask(fn, quiet) {
    if (this.task) return;
    var task = this.task = { cancelled: false, quiet: !!quiet };   // quiet : tâche brève, la liste reste affichée
    this.barEl.hidden = task.quiet;
    this.render();
    try {
      await fn(task);
    } catch(e) {
      if (!task.cancelled) {
        Zotero.logError(e);
        this.setStatus("Erreur : " + e.message, true);
      }
    }
    this.task = null;
    if (this.win.closed) return;
    this.barEl.hidden = true;
    this.renderKeepingScroll();
  }

  // ── Scan ──

  scan() {
    return this.runTask(async task => {
      var check = () => { if (task.cancelled) throw new Error("Interrompu"); };
      this.rows = [];
      this.recs = [];
      this.toCount = [];
      this.recLimit = RECOMMEND_PAGE;
      this.setStatus("");
      this.renderList();

      var scope = this.scopes.find(s => s.id === this.scopeDd.value);
      try {
        this.setProgress("Lecture des bookmarks Readeck…");
        var fetched = await fetchAllBookmarks(this.conn, (n, total) => {
          check();
          this.setProgress("Lecture des bookmarks Readeck : " + n + (total ? " / " + total : ""), n, total);
        });

        await this.loadKnownTags(fetched.bookmarks);

        var items = (await scope.getItems()).filter(i => i.isRegularItem() && !i.deleted);
        await Zotero.Items.loadDataTypes(items, ["itemData", "creators", "childItems"]);
        var match = (list, text) => matchLibrary(list, fetched.bookmarks, async i => {
          check();
          this.setProgress(text + " : " + i + " / " + list.length + " items", i, list.length);
          await Zotero.Promise.delay(0);
        });
        var rows = await match(items, "Rapprochement");

        // « Absent de Zotero » se juge sur toutes les bibliothèques, même si le scan ne porte que sur une partie
        var others = await match(await listOtherItems(this.scopes, items), "Recherche des bookmarks absents de Zotero");
        this.recs = listRecommendations(fetched.bookmarks, rows.concat(others));

        // Un même bookmark peut correspondre à plusieurs items : une seule requête
        var contents = new Map(), done = 0;
        await runPool(rows, 4, async row => {
          check();
          if (row.bookmark) {
            var id = row.bookmark.id;
            if (!contents.has(id)) contents.set(id, fetchBookmarkContent(this.conn, id));
            try {
              var content = await contents.get(id);
              // La fiche détaillée est plus fraîche que la liste
              ["labels", "read_progress", "is_marked", "is_archived"].forEach(k => {
                if (content.bookmark && content.bookmark[k] !== undefined) row.bookmark[k] = content.bookmark[k];
              });
              await evaluateRow(row, content);
            } catch(e) {
              Zotero.logError(e);
              row.state = "error";
              row.error = e.message;
            }
          }
          check();
          this.rows.push(row);
          this.setProgress("Lecture des annotations : " + (++done) + " / " + rows.length, done, rows.length);
        });
      } catch(e) {
        if (!task.cancelled) throw e;
        this.setStatus("Scan interrompu : résultats partiels.", true);
        return;
      } finally {
        this.sortRows();
        this.tab = (SCAN_STATES.find(s => this.count(s.id)) || SCAN_STATES[0]).id;
      }

      var missing = fetched.total !== null && fetched.bookmarks.length < fetched.total;
      this.setStatus(
        items.length + " items comparés à " + fetched.bookmarks.length + " bookmarks : " +
        new Set(this.rows.filter(r => r.bookmark).map(r => r.item.id)).size + " ont une correspondance." +
        (missing ? " Attention : Readeck annonce " + fetched.total + " bookmarks, la liste reçue est incomplète." : ""),
        missing
      );
    });
  }

  // Les lignes cochées d'abord, puis par titre ; les candidats d'un même item restent groupés
  sortRows() {
    this.rows.sort((a, b) =>
      (b.sure - a.sure) ||
      a.item.getDisplayTitle().localeCompare(b.item.getDisplayTitle()) ||
      (a.item.id - b.item.id));
  }

  // ── Import ──

  // Cocher sert aussi à taguer : n'est importé que ce qui a quelque chose à importer
  selectedRows() {
    return this.rows.filter(r => r.checked &&
      (r.state === "new" || (r.state === "update" && (r.plan.update.changed || r.replace))));
  }

  apply() {
    return this.runTask(async task => {
      var rows = this.selectedRows(), records = [], failed = 0, done = 0;
      for (var row of rows) {
        if (task.cancelled) break;
        this.setProgress("Import : " + done + " / " + rows.length, done, rows.length);
        try {
          // La note a pu changer depuis le scan : on recalcule avant d'écrire
          var plan = await planImport(row.item, row.bookmark.id, row.content, row.replace);
          var seen = row.plan.update ? row.plan.update.differing.length : 0;
          if (row.replace && plan.update && plan.update.differing.length > seen) {
            throw new Error("La note a été modifiée depuis le scan : relance-le avant de remplacer.");
          }
          records.push(await applyImport(row.item, row.bookmark.id, row.content, plan, this.conn));
          await evaluateRow(row, row.content);
          row.checked = false;
          row.sureBefore = row.sure;   // rétabli si l'import est annulé
          row.sure = true;
          row.open = false;
        } catch(e) {
          Zotero.logError(e);
          failed++;
          row.checked = false;
          row.state = "error";
          row.error = e.message;
        }
        done++;
      }
      if (records.length) this.lastImport = records;
      this.setStatus(records.length + " item(s) importé(s) ou actualisé(s)" +
        (failed ? ", " + failed + " en erreur" : "") +
        (task.cancelled ? ". Import interrompu avant la fin" : "") + ".", failed > 0 || task.cancelled);
    });
  }

  undo() {
    return this.runTask(async () => {
      var records = this.lastImport, kept = 0;
      this.lastImport = [];
      for (var i = records.length - 1; i >= 0; i--) {
        this.setProgress("Annulation…", records.length - i, records.length);
        if (!await undoImport(records[i])) kept++;
      }
      var ids = new Set(records.map(r => r.itemID));
      for (var row of this.rows) {
        if (!ids.has(row.item.id) || !row.content) continue;
        if (row.sureBefore !== undefined) { row.sure = row.sureBefore; delete row.sureBefore; }
        await evaluateRow(row, row.content);
        row.checked = false;
      }
      this.setStatus((records.length - kept) + " import(s) annulé(s)." +
        (kept ? " " + kept + " note(s) modifiée(s) entre-temps ont été laissées telles quelles." : ""), kept > 0);
    });
  }

  // ── Affichage ──

  count(state) { return this.rowsIn(state).length; }

  visibleRows() { return this.rowsIn(this.tab); }

  rowsIn(state) {
    if (state !== "recommend") return this.rows.filter(r => r.state === state);
    var recs = this.filteredRecs(), noted = this.filters.noted;
    // Un nombre encore inconnu ne vaut ni « avec » ni « sans »
    if (noted === "yes") return recs.filter(r => r.annotationCount > 0);
    if (noted === "no") return recs.filter(r => r.annotationCount === 0);
    return recs;
  }

  // Tous les filtres sauf celui des annotations, dont les nombres arrivent au fil du comptage
  filteredRecs() { return this.recs.filter(r => matchesFilters(r.bookmark, this.filters)); }

  hasResults() { return this.rows.length > 0 || this.recs.length > 0; }

  isActionable() { return !!SCAN_STATES.find(s => s.id === this.tab).actionable; }

  render() {
    var busy = this.task && !this.task.quiet;
    this.scanBtn.disabled = !!this.task && (this.task.quiet || this.task.cancelled);
    this.scanBtn.textContent = busy ? "Arrêter" : (this.hasResults() ? "Scanner à nouveau" : "Scanner");
    this.scopeDd.disabled = !!this.task;
    this.tabsEl.hidden = !this.hasResults();
    this.tabsEl.replaceChildren(...SCAN_STATES.map(s => this.h("button", {
      text: s.label + " (" + this.count(s.id) + ")",
      "aria-pressed": String(s.id === this.tab),
      onclick: () => { this.tab = s.id; this.render(); }
    })));
    this.renderFilterBar();
    this.renderList();
    this.renderFooter();
  }

  renderFooter() {
    var n = this.selectedRows().length, visible = this.visibleRows();
    var elsewhere = this.selectedRows().some(r => r.state !== this.tab);
    this.applyBtn.textContent = n
      ? "Importer " + n + " item(s)" + (elsewhere ? ", tous onglets confondus" : "")
      : "Importer";
    this.applyBtn.disabled = !n || !!this.task;
    this.applyBtn.hidden = this.tab === "recommend";   // rien à importer ici
    this.allBtn.hidden = !visible.length;
    this.allBtn.textContent = visible.some(r => r.checked) ? "Tout décocher"
      : this.isActionable() ? "Cocher les correspondances sûres" : "Tout cocher";
    this.allBtn.disabled = !!this.task;
    this.renderTagBar();
    this.undoBtn.hidden = !this.lastImport.length;
    this.undoBtn.disabled = !!this.task;
  }

  toggleAll() {
    var visible = this.visibleRows(), on = !visible.some(r => r.checked);
    visible.forEach(r => {
      r.checked = on && (!this.isActionable() || (r.sure && (r.state === "new" || r.plan.update.changed)));
      if (!on) r.replace = false;
    });
    this.render();
  }

  setChecked(row, checked) {
    row.checked = checked;
    if (checked) {
      // Un item n'est lié qu'à un bookmark : ses autres candidats se décochent
      if (row.item) this.rows.forEach(r => { if (r !== row && r.item.id === row.item.id) { r.checked = false; r.replace = false; } });
    } else {
      row.replace = false;
    }
    this.renderKeepingScroll();
  }

  renderKeepingScroll() {
    var top = this.listEl.scrollTop;
    var focused = this.doc.activeElement && this.doc.activeElement.id;
    this.render();
    this.listEl.scrollTop = top;
    if (focused && this.doc.getElementById(focused)) this.doc.getElementById(focused).focus();
  }

  renderList() {
    var rows = this.visibleRows();
    if (this.task && !this.task.quiet) {
      this.listEl.replaceChildren();
      return;
    }
    if (this.tab === "recommend" && this.recs.length) {
      this.renderRecommendations(rows);
      return;
    }
    if (!rows.length) {
      this.listEl.replaceChildren(this.h("p", { class: "blank", text: this.hasResults()
        ? "Rien dans cette catégorie."
        : "Le scan compare les items Zotero aux bookmarks Readeck (identifiant déjà lié, URL, DOI, puis titre) " +
          "et liste les annotations à importer ou à actualiser. Rien n'est modifié avant de cliquer sur Importer." }));
      return;
    }
    this.listEl.replaceChildren(...rows.map(r => this.renderRow(r)));
  }

  renderRow(row) {
    var { item, bookmark } = row;
    var uid = this.rows.indexOf(row);
    var actionable = this.isActionable();
    var title = item.getDisplayTitle() || "Sans titre";
    var meta = [item.getField("firstCreator"), (item.getField("year") || "")].filter(Boolean).join(", ");
    var differing = row.plan && row.plan.update ? row.plan.update.differing.length : 0;
    var changed = row.plan && row.plan.update ? row.plan.update.changed : row.state === "new";

    var body = this.h("div", null,
      this.h("div", { class: "title", text: title }),
      this.h("div", { class: "dim", text: meta }),
      bookmark && this.h("div", { class: "dim", text: "Readeck : " + (bookmark.title || bookmark.url || bookmark.id) +
        (bookmark.site_name ? " (" + bookmark.site_name + ")" : "") }),
      row.match.brokenLink && bookmark && this.h("div", { class: "err",
        text: "L'ancien identifiant Readeck de cet item n'existe plus ; importer le remplacera." }),
      row.error && this.h("div", { class: "err", text: row.error }),
      actionable && differing ? this.h("label", { class: "replace" },
        this.h("input", { type: "checkbox", id: "rep-" + uid, checked: row.replace, onchange: e => {
          row.replace = e.target.checked;
          if (row.replace) this.setChecked(row, true);
          else this.renderKeepingScroll();
        } }),
        (changed ? "Remplacer aussi " : "Remplacer ") + differing + " passage(s) qui diffèrent dans Zotero") : null,
      this.renderTags(row),
      this.h("div", { class: "actions" },
        actionable && this.h("button", { class: "link", id: "det-" + uid, "aria-expanded": String(!!row.open),
          text: row.open ? "Masquer le détail" : "Voir le détail",
          onclick: () => { row.open = !row.open; this.renderKeepingScroll(); } }),
        this.h("button", { class: "link", text: "Afficher dans Zotero", onclick: () => {
          this.mainWin.ZoteroPane.selectItem(item.id);
          this.mainWin.focus();
        } }),
        bookmark && this.h("button", { class: "link", text: "Ouvrir dans Readeck", onclick: () => {
          Zotero.launchURL(this.conn.serverUrl + "/bookmarks/" + bookmark.id);
        } }))
    );

    return this.h("div", { class: "row" },
      this.h("input", { type: "checkbox", id: "chk-" + uid, checked: !!row.checked, "aria-label": "Sélectionner : " + title,
        onchange: e => this.setChecked(row, e.target.checked) }),
      body,
      this.h("div", { class: "right" },
        this.h("div", null, this.h("span", { class: "badge" + (row.sure ? "" : " warn"),
          text: MATCH_LABELS[row.match.kind] + (row.sure ? "" : ", à vérifier") })),
        this.renderStatuses(row),
        this.h("div", { class: "dim", text: this.summary(row) })),
      actionable && row.open ? this.renderDetails(row) : null
    );
  }

  // ── Recommandations : bookmarks à ajouter soi-même dans Zotero ──

  buildFilterBar() {
    var f = this.filters;
    var changed = () => { this.recLimit = RECOMMEND_PAGE; this.render(); this.listEl.scrollTop = 0; };
    var select = (key, label, options) => {
      var dd = new Dropdown(this, label, value => { f[key] = value; changed(); });
      dd.setOptions(options);
      dd.el.setAttribute("data-filter", key);
      return dd;
    };

    this.favoriteEl = this.h("input", { type: "checkbox", id: "filter-favorite", checked: f.favorite,
      onchange: e => { f.favorite = e.target.checked; changed(); } });
    this.tagFilterDd = select("tag", "Filtrer par tag Readeck", [["", "Tous les tags"]]);
    this.filterCountEl = this.h("span", { class: "dim" });
    this.filterBar = this.h("div", { id: "filters" },
      this.h("p", { class: "dim", text: "Bookmarks Readeck absents de Zotero. Ouvre la page, ajoute-la avec le connecteur Zotero, " +
        "puis relance le scan pour importer ses annotations." }),
      this.h("label", null, this.favoriteEl, "Favoris seulement"),
      select("read", "Filtrer par état de lecture", [["", "Lus et non lus"], ["unread", "Non lus"], ["reading", "En cours"], ["read", "Lus"]]).el,
      select("archived", "Filtrer les archivés", [["", "Archivés ou non"], ["no", "Non archivés"], ["yes", "Archivés"]]).el,
      select("noted", "Filtrer par annotations", [["", "Annotés ou non"], ["yes", "Avec annotations"], ["no", "Sans annotation"]]).el,
      this.tagFilterDd.el,
      this.h("input", { type: "search", placeholder: "Titre, auteur, site…", "aria-label": "Rechercher dans les recommandations",
        oninput: e => { f.text = e.target.value; changed(); } }),
      this.filterCountEl);
    return this.filterBar;
  }

  renderFilterBar() {
    this.filterBar.hidden = this.tab !== "recommend" || !this.recs.length || !!(this.task && !this.task.quiet);
    if (this.filterBar.hidden) return;

    var counts = new Map();
    this.recs.forEach(r => (r.bookmark.labels || []).forEach(l => counts.set(l, (counts.get(l) || 0) + 1)));
    if (!counts.has(this.filters.tag)) this.filters.tag = "";
    this.tagFilterDd.setOptions([["", "Tous les tags"]].concat(Array.from(counts.keys()).sort((a, b) => a.localeCompare(b))
      .map(l => [l, l + " (" + counts.get(l) + ")"])));
    this.tagFilterDd.value = this.filters.tag;

    var text = this.count("recommend") + " sur " + this.recs.length;
    if (this.filters.noted) {
      var all = this.filteredRecs(), waiting = all.filter(r => this.isCounting(r)).length;
      var failed = all.filter(r => r.annotationCount === null).length;
      if (waiting) text += ", comptage des annotations : " + (all.length - waiting) + " / " + all.length;
      if (failed) text += ", " + failed + " au nombre d'annotations indisponible";
    }
    this.filterCountEl.textContent = text;
  }

  renderRecommendations(recs) {
    var shown = recs.slice(0, this.recLimit);
    this.countAnnotations(this.filters.noted ? this.filteredRecs() : shown);
    if (!recs.length) {
      var waiting = this.filters.noted && this.filteredRecs().some(r => this.isCounting(r));
      this.listEl.replaceChildren(this.h("div", { class: "blank" },
        this.h("p", { text: waiting ? "Comptage des annotations en cours…"
          : "Aucun bookmark absent de Zotero ne correspond à ces filtres." }),
        this.filters.favorite ? this.h("button", { text: "Inclure les bookmarks non favoris",
          onclick: () => { this.favoriteEl.checked = this.filters.favorite = false; this.render(); } }) : null));
      return;
    }
    this.listEl.replaceChildren(...shown.map(r => this.renderRecommendation(r)));
    if (recs.length > this.recLimit) {
      this.listEl.append(this.h("div", { class: "more" }, this.h("button", {
        text: "Afficher la suite (" + (recs.length - this.recLimit) + ")",
        onclick: () => { this.recLimit += RECOMMEND_PAGE; this.renderKeepingScroll(); } })));
    }
  }

  isCounting(rec) { return rec.annotationCount === undefined || rec.annotationCount === "pending"; }

  // Readeck ne donne pas ce nombre dans la liste : une requête par bookmark, pour les seules lignes affichées,
  // ou pour toutes celles que retiennent les autres filtres si l'on filtre par annotations
  countAnnotations(recs) {
    this.toCount = recs.filter(r => r.annotationCount === undefined);
    for (var i = Math.min(4 - this.counters, this.toCount.length); i > 0; i--) this.runCounter();
  }

  async runCounter() {
    this.counters++;
    while (this.toCount.length && !this.win.closed) {
      var rec = this.toCount.shift();
      rec.annotationCount = "pending";
      try {
        rec.annotationCount = (await fetchAnnotations(this.conn, rec.bookmark.id)).length;
      } catch(e) {
        Zotero.logError(e);
        rec.annotationCount = null;
      }
      if (this.win.closed) break;
      var line = this.doc.getElementById("count-" + rec.bookmark.id);
      if (line) line.textContent = this.countLabel(rec);
      if (this.filters.noted) this.refreshSoon();
    }
    this.counters--;
  }

  // Le filtre par annotations change la liste à chaque réponse : on regroupe les rafraîchissements
  refreshSoon() {
    if (this.refreshing) return;
    this.refreshing = true;
    setTimeout(() => {
      this.refreshing = false;
      if (!this.win.closed && !this.task) this.renderKeepingScroll();
    }, 250);
  }

  countLabel(rec) {
    var n = rec.annotationCount;
    if (this.isCounting(rec)) return "Annotations : …";
    if (n === null) return "Nombre d'annotations indisponible";
    return n === 0 ? "Aucune annotation" : n + (n > 1 ? " annotations" : " annotation");
  }

  renderRecommendation(rec) {
    var b = rec.bookmark, title = b.title || b.url || b.id;
    return this.h("div", { class: "row" },
      this.h("input", { type: "checkbox", id: "rec-" + b.id, checked: rec.checked, "aria-label": "Sélectionner : " + title,
        onchange: e => this.setChecked(rec, e.target.checked) }),
      this.h("div", null,
        this.h("div", { class: "title", text: title }),
        this.h("div", { class: "dim", text: [(b.authors || []).join(", "), b.site_name, String(b.published || "").slice(0, 4)]
          .filter(Boolean).join(" · ") }),
        this.h("div", { class: "dim", id: "count-" + b.id, text: this.countLabel(rec) }),
        this.renderTags(rec),
        this.h("div", { class: "actions" },
          /^https?:/i.test(b.url || "") && this.h("button", { class: "link", text: "Ouvrir la page",
            onclick: () => Zotero.launchURL(b.url) }),
          this.h("button", { class: "link", text: "Ouvrir dans Readeck",
            onclick: () => Zotero.launchURL(this.conn.serverUrl + "/bookmarks/" + b.id) }),
          rec.maybe && this.h("button", { class: "link", text: "Afficher l'item proche dans Zotero", onclick: () => {
            this.mainWin.ZoteroPane.selectItem(rec.maybe.id);
            this.mainWin.focus();
          } }))),
      this.h("div", { class: "right" },
        rec.maybe && this.h("div", null, this.h("span", { class: "badge warn", text: "Peut-être déjà dans Zotero" })),
        this.renderStatuses(rec)));
  }

  // ── Tags Readeck (« étiquettes » dans son interface) ──

  renderStatusIcon(status) {
    var NS = "http://www.w3.org/2000/svg", icon = STATUS_ICONS[status.icon];
    var svg = this.doc.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    var path = attrs => {
      var p = this.doc.createElementNS(NS, "path");
      Object.entries(Object.assign({ d: icon.d, fill: icon.fill ? "currentColor" : "none", stroke: "currentColor",
        "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }, attrs)).forEach(([k, v]) => p.setAttribute(k, v));
      svg.append(p);
    };
    if (status.progress) {
      // Anneau estompé, recouvert en proportion de la lecture
      path({ opacity: ".3" });
      path({ pathLength: "100", "stroke-dasharray": status.progress + " 100", "stroke-linecap": "butt" });
    } else {
      path({});
    }
    return svg;
  }

  renderStatuses(row) {
    var statuses = row.bookmark ? bookmarkStatuses(row.bookmark) : [];
    return statuses.length ? this.h("div", { class: "statuses" }, statuses.map(s =>
      this.h("span", { class: "status " + s.id }, this.renderStatusIcon(s), s.label))) : null;
  }

  renderTags(row) {
    if (!row.bookmark) return null;
    var labels = row.bookmark.labels || [];
    return labels.length ? this.h("div", { class: "tags" }, labels.map(l => this.h("span", { class: "tag" }, l,
      this.h("button", { text: "×", "aria-label": "Retirer le tag " + l, title: "Retirer ce tag dans Readeck",
        onclick: () => this.removeTag(row.bookmark, l) })))) : null;
  }

  buildTagBar() {
    this.tagInput = this.h("input", { type: "text", id: "tag-input", placeholder: "Tag à ajouter dans Readeck…", autocomplete: "off",
      role: "combobox", "aria-label": "Tag à ajouter dans Readeck aux lignes cochées", "aria-controls": "tag-list", "aria-expanded": "false",
      oninput: () => { this.suggestTags(); this.renderTagBar(); },
      onkeydown: e => this.onTagKey(e),
      onblur: () => this.closeTagList() });
    this.tagList = this.h("div", { id: "tag-list", role: "listbox", hidden: true });
    this.tagBtn = this.h("button", { onclick: () => this.tagSelection(this.tagInput.value) });
    this.tagUndoBtn = this.h("button", { class: "link", onclick: () => this.undoTag() });
    this.tagBar = this.h("div", { id: "tagbar" },
      this.h("div", { class: "field" }, this.tagInput, this.tagList), this.tagBtn, this.tagUndoBtn);
    return this.tagBar;
  }

  // Le tag ne vise que l'onglet affiché : les lignes cochées d'office ailleurs ne sont pas sous les yeux.
  // Un bookmark commun à plusieurs items ne compte qu'une fois.
  taggableBookmarks() {
    return Array.from(new Set(this.visibleRows().filter(r => r.checked && r.bookmark).map(r => r.bookmark)));
  }

  renderTagBar() {
    var n = this.taggableBookmarks().length;
    this.tagBar.hidden = !this.hasResults() || !!(this.task && !this.task.quiet);
    this.tagBtn.textContent = n ? "Taguer " + n + " bookmark(s) coché(s) ici" : "Coche des lignes à taguer";
    this.tagBtn.disabled = !n || !this.tagInput.value.trim() || !!this.task;
    this.tagUndoBtn.hidden = !this.lastTagged;
    this.tagUndoBtn.disabled = !!this.task;
    if (this.lastTagged) this.tagUndoBtn.textContent = "Annuler le tag « " + this.lastTagged.name + " »";
  }

  async loadKnownTags(bookmarks) {
    try {
      this.knownTags = await fetchLabels(this.conn);
    } catch(e) {
      // À défaut, les étiquettes portées par les bookmarks reçus
      Zotero.logError(e);
      var counts = new Map();
      bookmarks.forEach(b => (b.labels || []).forEach(l => counts.set(l, (counts.get(l) || 0) + 1)));
      this.knownTags = Array.from(counts, ([name, count]) => ({ name: name, count: count }));
    }
  }

  suggestTags() {
    var typed = normalizeTitle(this.tagInput.value), raw = this.tagInput.value.trim().toLowerCase();
    // Sans tenir compte des accents ni de la casse ; à défaut de lettres (« ★ »), texte brut
    var position = t => typed ? normalizeTitle(t.name).indexOf(typed) : t.name.toLowerCase().indexOf(raw);
    var hits = raw ? this.knownTags.map(t => ({ t: t, at: position(t) })).filter(h => h.at >= 0) : [];
    // Débuts de mot d'abord, puis les plus utilisées
    hits.sort((a, b) => ((a.at > 0) - (b.at > 0)) || (b.t.count - a.t.count) || a.t.name.localeCompare(b.t.name));
    this.tagList.replaceChildren(...hits.slice(0, 12).map((h, i) => this.h("div", {
      id: "tag-opt-" + i, role: "option", "aria-selected": "false", "data-tag": h.t.name, text: h.t.name,
      // mousedown : avant que le champ ne perde le focus
      onmousedown: e => { e.preventDefault(); this.pickTag(h.t.name); }
    })));
    this.tagList.hidden = !hits.length;
    this.tagInput.setAttribute("aria-expanded", String(!!hits.length));
    this.tagInput.removeAttribute("aria-activedescendant");
  }

  closeTagList() {
    this.tagList.hidden = true;
    this.tagList.replaceChildren();
    this.tagInput.setAttribute("aria-expanded", "false");
    this.tagInput.removeAttribute("aria-activedescendant");
  }

  pickTag(tag) {
    this.tagInput.value = tag;
    this.closeTagList();
    this.renderTagBar();
  }

  onTagKey(e) {
    if (e.isComposing) return;
    var options = Array.from(this.tagList.children);
    var at = options.findIndex(o => o.getAttribute("aria-selected") === "true");
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && options.length) {
      e.preventDefault();
      if (at >= 0) options[at].setAttribute("aria-selected", "false");
      at = e.key === "ArrowDown" ? (at + 1) % options.length : (at <= 0 ? options.length : at) - 1;
      options[at].setAttribute("aria-selected", "true");
      options[at].scrollIntoView({ block: "nearest" });
      this.tagInput.setAttribute("aria-activedescendant", options[at].id);
    } else if (e.key === "Enter") {
      e.preventDefault();
      // Premier Entrée : choisit la proposition surlignée ; le suivant applique
      if (at >= 0) this.pickTag(options[at].getAttribute("data-tag"));
      else this.tagSelection(this.tagInput.value);
    } else if (e.key === "Escape" && !this.tagList.hidden) {
      e.preventDefault();
      this.closeTagList();
    }
  }

  /** Ajoute le tag, dans Readeck, aux bookmarks cochés de l'onglet. Immédiat, et indépendant de l'import. */
  async tagSelection(value) {
    var name = value.trim().normalize(), bookmarks = this.taggableBookmarks();
    if (!name || !bookmarks.length || this.task) return;
    this.closeTagList();
    await this.runTask(async () => {
      var todo = bookmarks.filter(b => !(b.labels || []).includes(name));
      var result = await this.writeTag(todo, name, true);
      if (result.done.length) {
        this.lastTagged = { name: name, bookmarks: result.done };
        if (!this.knownTags.some(t => t.name === name)) this.knownTags.push({ name: name, count: result.done.length });
      }
      if (!result.error) this.tagInput.value = "";
      this.reportTag("Tag « " + name + " » ajouté dans Readeck à " + result.done.length + " bookmark(s)" +
        (todo.length < bookmarks.length ? " ; " + (bookmarks.length - todo.length) + " l'avai(en)t déjà" : ""), result, todo);
    }, true);
    if (!this.win.closed) this.tagInput.focus();
  }

  removeTag(bookmark, name) {
    return this.runTask(async () => {
      var result = await this.writeTag([bookmark], name, false);
      this.reportTag("Tag « " + name + " » retiré de " + result.done.length + " bookmark(s) dans Readeck", result, [bookmark]);
    }, true);
  }

  undoTag() {
    var last = this.lastTagged;
    return this.runTask(async () => {
      var todo = last.bookmarks.filter(b => (b.labels || []).includes(last.name));
      var result = await this.writeTag(todo, last.name, false);
      var left = todo.filter(b => !result.done.includes(b));
      this.lastTagged = left.length ? { name: last.name, bookmarks: left } : null;
      this.reportTag("Tag « " + last.name + " » retiré de " + result.done.length + " bookmark(s) dans Readeck", result, todo);
    }, true);
  }

  /** Un échec (droits, réseau…) arrête la série : il se répéterait sur les suivants. */
  async writeTag(bookmarks, name, add) {
    var done = [], error = null;
    var write = async b => {
      if (error) return;
      try {
        b.labels = await setBookmarkLabel(this.conn, b.id, name, add);
        done.push(b);
        this.setStatus("Tag « " + name + " » : " + done.length + " / " + bookmarks.length);
      } catch(e) {
        Zotero.logError(e);
        error = error || e;
      }
    };
    // Le premier seul, pour ne pas lancer une rafale de requêtes vouées à l'échec
    await runPool(bookmarks.slice(0, 1), 1, write);
    await runPool(bookmarks.slice(1), 4, write);
    return { done: done, error: error };
  }

  reportTag(text, result, todo) {
    this.setStatus(text + "." + (result.error
      ? " " + (todo.length - result.done.length) + " non traité(s) : " + result.error.message : ""), !!result.error);
  }

  summary(row) {
    if (row.state === "new") {
      return [row.content.annotations.length && row.content.annotations.length + " annotation(s)",
        row.content.bookmarkNote && "note de lecture"].filter(Boolean).join(" + ");
    }
    if (row.state !== "update") return "";
    var u = row.plan.update;
    return [u.added.length && u.added.length + " à ajouter",
      u.completed.length && u.completed.length + " à compléter",
      u.differing.length && u.differing.length + " différent(s)"].filter(Boolean).join(", ");
  }

  renderDetails(row) {
    var update = row.plan.update;
    var changes = [];
    var quote = ann => {
      var q = this.h("div", { class: "quote", text: ann.text || "(sans texte)" });
      q.style.borderLeftColor = colorToDot(ann.color || "yellow");
      return this.h("div", { class: "change" }, q, ann.note ? this.h("div", { text: "→ " + ann.note }) : null);
    };
    if (!update) {
      if (row.content.bookmarkNote) changes.push(this.change("Note de lecture", row.content.bookmarkNote));
      changes.push(...row.content.annotations.map(quote));
    } else {
      if (row.plan.noteCount > 1) {
        changes.push(this.h("div", { class: "change dim", text: row.plan.noteCount +
          " notes Readeck existent pour cet item : la plus complète sera actualisée, les autres ne changent pas." }));
      }
      changes.push(...update.differing.map(d => this.h("div", { class: "change" },
        this.h("div", { class: "what", text: d.what + " : versions différentes" }),
        this.h("div", { text: "Dans Zotero : " + d.before }),
        this.h("div", { text: "Dans Readeck : " + d.after }))));
      changes.push(...update.completed.map(c => this.change(c.what, c.after)));
      changes.push(...update.added.map(quote));
    }
    return this.h("div", { class: "details" }, changes);
  }

  change(what, text) {
    return this.h("div", { class: "change" }, this.h("div", { class: "what", text: what }), this.h("div", { text: text }));
  }
}
