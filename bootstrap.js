/* Readeck2Zotero v0.3.0 */

var PREF_URL   = "extensions.readeck-import.serverUrl";
var PREF_TOKEN = "extensions.readeck-import.apiToken";
var PLUGIN_ID  = "readeck-import@zotero-plugin";
var TOOLS_ID   = "readeck-import-tools";
var CTX_ID     = "readeck-import-ctx";
var CTX_SEP_ID = "readeck-import-ctx-sep";

// Chargés dans le même scope que ce fichier
var PLUGIN_FILES = ["i18n.js", "match.js", "note.js", "scan.js"];

// ── Lifecycle ─────────────────────────────────────────────────────────────────

async function startup({ id, version, rootURI }, reason) {
  await Zotero.initializationPromise;

  // Sans cache : sinon Zotero peut garder le code de la version précédente après une mise à jour
  PLUGIN_FILES.forEach(function(file) {
    Services.scriptloader.loadSubScriptWithOptions(rootURI + file, { ignoreCache: true });
  });

  for (let win of Services.wm.getEnumerator("navigator:browser")) {
    addToWindow(win);
  }
  Services.wm.addListener(winListener);
}

function shutdown({ id, version, rootURI }, reason) {
  Services.wm.removeListener(winListener);
  closeScanWindow();
  for (let win of Services.wm.getEnumerator("navigator:browser")) {
    removeFromWindow(win);
  }
}

function install() {}
function uninstall() {}
function onMainWindowLoad({ window }) { addToWindow(window); }
function onMainWindowUnload({ window }) { removeFromWindow(window); }

var winListener = {
  onOpenWindow(xulWin) {
    let win;
    try {
      win = xulWin.QueryInterface(Ci.nsIInterfaceRequestor)
                  .getInterface(Ci.mozIDOMWindowProxy);
    } catch(e) { return; }
    win.addEventListener("load", function onLoad() {
      win.removeEventListener("load", onLoad);
      addToWindow(win);
    });
  },
  onCloseWindow() {},
  onWindowTitleChange() {}
};

// ── UI : Menu Outils + clic-droit ─────────────────────────────────────────────

function addToWindow(win) {
  var doc = win.document;

  // Menu Outils → Importer annotations Readeck
  var toolsPopup = doc.getElementById("menu_ToolsPopup");
  if (toolsPopup && !doc.getElementById(TOOLS_ID)) {
    var sep = doc.createXULElement("menuseparator");
    sep.id = TOOLS_ID + "-sep";
    toolsPopup.appendChild(sep);

    var mi = doc.createXULElement("menuitem");
    mi.id = TOOLS_ID;
    mi.setAttribute("label", t("menu.import"));
    mi.addEventListener("command", function() {
      importAnnotations(win).catch(function(e) {
        zalert(win, t("err.prefix", { msg: e.message }));
      });
    });
    toolsPopup.appendChild(mi);

    var miScan = doc.createXULElement("menuitem");
    miScan.id = TOOLS_ID + "-scan";
    miScan.setAttribute("label", t("menu.scan"));
    miScan.addEventListener("command", function() { openScanWindow(win); });
    toolsPopup.appendChild(miScan);

    var miCfg = doc.createXULElement("menuitem");
    miCfg.id = TOOLS_ID + "-cfg";
    miCfg.setAttribute("label", t("menu.config"));
    miCfg.addEventListener("command", function() { openConfigDialog(win); });
    toolsPopup.appendChild(miCfg);
  }

  // Bouton logo dans la toolbar Zotero
  // Zotero 7+ : la barre d'outils des items ; "zotero-toolbar" n'existait que sur Zotero 6
  var toolbar = doc.getElementById("zotero-items-toolbar")
             || doc.getElementById("zotero-toolbar");
  if (toolbar && !doc.getElementById(TOOLS_ID + "-btn")) {
    var btn = doc.createXULElement("toolbarbutton");
    btn.id = TOOLS_ID + "-btn";
    btn.setAttribute("class", "zotero-tb-button");
    btn.setAttribute("tabindex", "-1");
    btn.setAttribute("tooltiptext", t("toolbar.tooltip"));
    btn.setAttribute("style",
      "margin:2px 4px;padding:2px;width:24px;height:24px;" +
      "list-style-image:url(\"data:image/svg+xml," + encodeURIComponent(READECK_SVG) + "\");" +
      "-moz-appearance:none;border:none;background:transparent;cursor:pointer;"
    );
    btn.addEventListener("command", function() {
      if (!win.ZoteroPane.getSelectedItems().length) { openScanWindow(win); return; }
      importAnnotations(win).catch(function(e) {
        zalert(win, t("err.prefix", { msg: e.message }));
      });
    });
    // Avant le spacer : le bouton reste groupé avec les boutons natifs, à gauche de la recherche
    var spacer = toolbar.querySelector("spacer");
    if (spacer) toolbar.insertBefore(btn, spacer);
    else toolbar.appendChild(btn);
  }

  // Clic-droit sur item (gardé pour commodité)
  var itemmenu = doc.getElementById("zotero-itemmenu");
  if (itemmenu && !doc.getElementById(CTX_ID)) {
    var sep2 = doc.createXULElement("menuseparator");
    sep2.id = CTX_SEP_ID;
    itemmenu.appendChild(sep2);

    var mi2 = doc.createXULElement("menuitem");
    mi2.id = CTX_ID;
    mi2.setAttribute("label", t("menu.import"));
    mi2.addEventListener("command", function() {
      importAnnotations(win).catch(function(e) {
        zalert(win, t("err.prefix", { msg: e.message }));
      });
    });
    itemmenu.appendChild(mi2);
  }
}

/** Reconstruit menus et bouton, p. ex. après un changement de langue. */
function refreshWindows() {
  for (let w of Services.wm.getEnumerator("navigator:browser")) {
    removeFromWindow(w);
    addToWindow(w);
  }
}

function removeFromWindow(win) {
  var doc = win.document;
  [TOOLS_ID, TOOLS_ID + "-sep", TOOLS_ID + "-scan", TOOLS_ID + "-cfg", TOOLS_ID + "-btn", CTX_ID, CTX_SEP_ID].forEach(function(id) {
    var el = doc.getElementById(id);
    if (el) el.remove();
  });
}

// ── HTTP ──────────────────────────────────────────────────────────────────────

async function xhrGetJson(url, token) {
  return (await xhrGet(url, token)).data;
}

// Retourne { data, total } ; total vient de l'en-tête Total-Count des listes paginées
function xhrGet(url, token) {
  return xhrSend("GET", url, token);
}

function xhrSend(method, url, token, body) {
  return new Promise(function(resolve, reject) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.setRequestHeader("Authorization", "Bearer " + token);
    xhr.setRequestHeader("Accept", "application/json");
    if (body) xhr.setRequestHeader("Content-Type", "application/json");
    xhr.setRequestHeader("If-None-Match", "");
    xhr.setRequestHeader("If-Modified-Since", "Thu, 01 Jan 1970 00:00:00 GMT");
    xhr.setRequestHeader("Cache-Control", "no-cache");
    xhr.setRequestHeader("Pragma", "no-cache");
    xhr.onload = function() {
      if (xhr.status >= 200 && xhr.status < 300) {
        var data;
        try { data = xhr.responseText || method === "GET" ? JSON.parse(xhr.responseText) : null; }
        catch(e) { reject(new Error(t("err.json", { text: xhr.responseText.slice(0, 120) }))); return; }
        var total = parseInt(xhr.getResponseHeader("Total-Count"), 10);
        resolve({ data: data, total: isNaN(total) ? null : total });
      } else {
        reject(new Error("HTTP " + xhr.status + " — " + xhr.responseText.slice(0, 120)));
      }
    };
    xhr.onerror = function() { reject(new Error(t("err.network"))); };
    xhr.timeout = 60000;
    xhr.ontimeout = function() { reject(new Error(t("err.timeout"))); };
    xhr.send(body ? JSON.stringify(body) : null);
  });
}

// ── Client Readeck ────────────────────────────────────────────────────────────

/** Retourne { serverUrl, apiToken }, en proposant la configuration si elle manque ; sinon null. */
function getConnection(win) {
  function read() {
    return {
      serverUrl: (Zotero.Prefs.get(PREF_URL, true) || "").replace(/\/$/, ""),
      apiToken:  Zotero.Prefs.get(PREF_TOKEN, true) || ""
    };
  }
  var conn = read();
  if (!conn.serverUrl || !conn.apiToken) {
    if (!openConfigDialog(win)) return null;
    conn = read();
  }
  return conn.serverUrl && conn.apiToken ? conn : null;
}

/** Tous les bookmarks, page par page. onPage(reçus, total|null) peut lever une exception pour interrompre. */
async function fetchAllBookmarks(conn, onPage) {
  var byId = new Map(), offset = 0, total = null;
  while (true) {
    var page = await xhrGet(
      conn.serverUrl + "/api/bookmarks?limit=100&offset=" + offset + "&_=" + Date.now(),
      conn.apiToken
    );
    var list = Array.isArray(page.data) ? page.data : (page.data.items || page.data.bookmarks || []);
    if (page.total !== null) total = page.total;
    var before = byId.size;
    list.forEach(function(b) { if (b && b.id) byId.set(b.id, b); });
    offset += list.length;
    onPage(byId.size, total);
    // Une page sans nouveauté évite de boucler si le serveur ignore « offset »
    if (!list.length || byId.size === before || (total !== null && offset >= total)) break;
  }
  return { bookmarks: Array.from(byId.values()), total: total };
}

/** Étiquettes existantes dans Readeck, les plus utilisées d'abord. */
async function fetchLabels(conn) {
  var raw = await xhrGetJson(conn.serverUrl + "/api/bookmarks/labels?_=" + Date.now(), conn.apiToken);
  return (Array.isArray(raw) ? raw : (raw.items || []))
    .map(function(l) { return typeof l === "string" ? { name: l, count: 0 } : { name: l.name, count: l.count || 0 }; })
    .filter(function(l) { return l.name; });
}

/**
 * Ajoute (add) ou retire une étiquette d'un bookmark, sans toucher aux autres.
 * Relit ensuite le bookmark : c'est l'état réel du serveur qui fait foi. Retourne ses étiquettes.
 */
async function setBookmarkLabel(conn, bookmarkId, label, add) {
  var url = conn.serverUrl + "/api/bookmarks/" + bookmarkId;
  try {
    await xhrSend("PATCH", url, conn.apiToken, add ? { add_labels: [label] } : { remove_labels: [label] });
  } catch(e) {
    if (/^HTTP 40[13]/.test(e.message)) {
      throw new Error(t("err.writeDenied", { msg: e.message }));
    }
    throw e;
  }
  var bookmark = await xhrGetJson(url + "?_=" + Date.now(), conn.apiToken);
  var labels = bookmark && Array.isArray(bookmark.labels) ? bookmark.labels : [];
  if (labels.includes(label) !== add) throw new Error(t("err.tagNotSaved"));
  return labels;
}

async function fetchAnnotations(conn, bookmarkId) {
  var raw = await xhrGetJson(
    conn.serverUrl + "/api/bookmarks/" + bookmarkId + "/annotations?_=" + Date.now(), conn.apiToken);
  return Array.isArray(raw) ? raw : (raw.results || raw.annotations || raw.items || []);
}

/** Annotations triées et note de lecture d'un bookmark ; bookmark : sa fiche détaillée, ou null. */
async function fetchBookmarkContent(conn, bookmarkId) {
  // Non bloquant : un serveur antérieur à la 0.23 ne renvoie pas de champ « note »
  var bookmarkNote = "", bookmark = null;
  try {
    bookmark = await xhrGetJson(conn.serverUrl + "/api/bookmarks/" + bookmarkId + "?_=" + Date.now(), conn.apiToken);
    if (bookmark && typeof bookmark.note === "string") bookmarkNote = bookmark.note.trim();
  } catch(e) {
    Zotero.logError(e);
  }

  var annotations = await fetchAnnotations(conn, bookmarkId);
  return { annotations: sortAnnotations(annotations), bookmarkNote: bookmarkNote, bookmark: bookmark };
}

// ── Import dans un item ───────────────────────────────────────────────────────

/**
 * Cherche la note déjà importée pour ce bookmark et calcule ce qu'il faudrait y changer.
 * Retourne { note, update, noteCount } ; note et update valent null si tout est à créer.
 */
async function planImport(item, bookmarkId, content, replaceDiffering) {
  var notes = Zotero.Items.get(item.getNotes());
  await Zotero.Items.loadDataTypes(notes, ["note"]);
  notes = notes.filter(function(n) { return noteRefersToBookmark(n.getNote(), bookmarkId); });

  // Les versions précédentes créaient une note à chaque import : on retient la plus complète,
  // puis la plus récente
  var plan = { note: null, update: null, noteCount: notes.length };
  notes.forEach(function(n) {
    var update = updateNote(n.getNote(), content.annotations, content.bookmarkNote, replaceDiffering);
    if (!plan.note || update.matched > plan.update.matched ||
        (update.matched === plan.update.matched && n.dateModified > plan.note.dateModified)) {
      plan.note = n;
      plan.update = update;
    }
  });
  return plan;
}

/** Écrit le plan. Retourne de quoi l'annuler (voir undoImport). */
async function applyImport(item, bookmarkId, content, plan, conn) {
  var record = { itemID: item.id };

  if (getReadeckIdFromExtra(item) !== bookmarkId) {
    record.extraBefore = item.getField("extra") || "";
    setReadeckIdInExtra(item, bookmarkId);
    record.extraAfter = item.getField("extra") || "";
    await item.saveTx();
  }

  if (!plan.note) {
    var note = new Zotero.Item("note");
    note.libraryID = item.libraryID;
    note.parentID  = item.id;
    note.setNote(buildNote(
      content.annotations,
      item.getField("title") || t("untitled"),
      conn.serverUrl + "/bookmarks/" + bookmarkId,
      content.bookmarkNote
    ));
    await note.saveTx();
    record.noteID = note.id;
    record.noteAfter = note.getNote();
  } else if (plan.update.changed) {
    record.noteID = plan.note.id;
    record.noteBefore = plan.note.getNote();
    plan.note.setNote(plan.update.html);
    record.noteAfter = plan.note.getNote();
    await plan.note.saveTx();
  }
  return record;
}

/** Annule un import. Retourne false si la note a été modifiée depuis : elle est alors laissée telle quelle. */
async function undoImport(record) {
  if (record.noteID) {
    var note = await Zotero.Items.getAsync(record.noteID);
    if (note && !note.deleted) {
      await note.loadDataType("note");
      if (note.getNote() !== record.noteAfter) return false;
      if (record.noteBefore === undefined) note.deleted = true;
      else note.setNote(record.noteBefore);
      await note.saveTx();
    }
  }
  if (record.extraAfter !== undefined) {
    var item = await Zotero.Items.getAsync(record.itemID);
    if (item && (item.getField("extra") || "") === record.extraAfter) {
      item.setField("extra", record.extraBefore);
      await item.saveTx();
    }
  }
  return true;
}

async function importAnnotations(win) {
  var conn = getConnection(win);
  if (!conn) return;

  var zoteroItem = Zotero.getActiveZoteroPane().getSelectedItems()[0];
  if (!zoteroItem || !zoteroItem.isRegularItem()) {
    zalert(win, t("import.selectItem"));
    return;
  }

  // ── Étape 1 : ID depuis Extra, sinon chercher par titre ───────────────────
  var bookmarkId = getReadeckIdFromExtra(zoteroItem);

  if (!bookmarkId) {
    var title = zoteroItem.getField("title") || "";
    if (title) {
      try {
        var searchData = await xhrGetJson(
          conn.serverUrl + "/api/bookmarks?title=" + encodeURIComponent(title) + "&_=" + Date.now(),
          conn.apiToken
        );
        var hits = Array.isArray(searchData) ? searchData : (searchData.items || searchData.bookmarks || []);
        if (hits.length > 0) bookmarkId = hits[0].id;
      } catch(e) {
        Zotero.logError(e);
      }
    }

    if (!bookmarkId) {
      var hint = title ? t("import.notFound", { title: title }) : "";
      var input = zprompt(win, hint + t("import.askId"), "");
      if (!input) return;
      bookmarkId = extractId(input);
      if (!bookmarkId) { zalert(win, t("import.badFormat")); return; }
    }

    setReadeckIdInExtra(zoteroItem, bookmarkId);
    await zoteroItem.saveTx();
  }

  // ── Étape 2 : récupérer la note de lecture et les annotations ─────────────
  var content;
  try {
    content = await fetchBookmarkContent(conn, bookmarkId);
  } catch(e) {
    zalert(win, t("import.fetchError", { msg: e.message }));
    return;
  }

  if (!content.annotations.length && !content.bookmarkNote) {
    zalert(win, t("import.nothing", { id: bookmarkId }));
    return;
  }

  // ── Étape 3 : créer la note, ou actualiser celle qui existe ───────────────
  var plan = await planImport(zoteroItem, bookmarkId, content, false);

  if (plan.note && plan.update.differing.length) {
    var replace = Services.prompt.confirm(win, "Readeck2Zotero",
      tn("import.differHead", plan.update.differing.length) + "\n\n" +
      plan.update.differing.slice(0, 5).map(function(d) {
        return "• " + d.what + "\n   " + t("diff.zotero", { text: incipit(d.before, 90) }) +
          "\n   " + t("diff.readeck", { text: incipit(d.after, 90) });
      }).join("\n") +
      "\n\n" + tn("import.differFoot", plan.update.differing.length));
    if (replace) plan = await planImport(zoteroItem, bookmarkId, content, true);
  }

  await applyImport(zoteroItem, bookmarkId, content, plan, conn);

  if (!plan.note) {
    zalert(win, t("import.created", { what: summarizeContent(content.annotations.length, !!content.bookmarkNote) }));
  } else if (plan.update.changed) {
    zalert(win, t("import.updated", { what: describeUpdate(plan.update, replace) }));
  } else {
    zalert(win, t("import.upToDate"));
  }
}

function describeUpdate(update, replaced) {
  var parts = [];
  if (update.added.length) parts.push(tn("upd.added", update.added.length));
  if (update.completed.length) parts.push(tn("upd.completed", update.completed.length));
  if (replaced && update.differing.length) parts.push(tn("upd.replaced", update.differing.length));
  return parts.join(", ");
}

// ── SVG logo Readeck (inline pour le bouton toolbar) ─────────────────────────

var READECK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="m398.6 144.7-217 101.2v155.5l276.6-129z" fill="#fbce55"/><path d="M181.6 249.2v155.5L411.8 512 398 427.8l73.3-43.5z" fill="#46bbd6"/><path d="M40.6 77.7h140.9v417.5H40.6z" fill="#096f86"/><path d="M40.6 77.7v9l407.9 190.2 9.7-4.5z" fill-opacity=".31"/><path d="m181.6 0-141 77.7 417.5 194.7V116.9z" fill="#46bbd6"/></svg>';

// ── Dialogue de configuration ─────────────────────────────────────────────────

function openConfigDialog(win) {
  // Langue d'abord : les invites suivantes s'affichent déjà dans la langue choisie
  var langs = ["auto", "fr", "en", "de"];
  var currentLang = Zotero.Prefs.get(PREF_LOCALE, true) || "auto";
  var langSel = { value: Math.max(0, langs.indexOf(currentLang)) };
  if (Services.prompt.select(win, t("config.title"), t("config.language"),
      [t("lang.auto"), "Français", "English", "Deutsch"], langSel)) {
    if (langs[langSel.value] !== currentLang) {
      Zotero.Prefs.set(PREF_LOCALE, langs[langSel.value], true);
      refreshWindows();
    }
  }

  var currentUrl   = Zotero.Prefs.get(PREF_URL, true) || "";
  var currentToken = Zotero.Prefs.get(PREF_TOKEN, true) || "";

  var urlRes = { value: currentUrl };
  var ok = Services.prompt.prompt(win, t("config.title"),
    t("config.url"), urlRes, null, {});
  if (!ok) return false;
  var newUrl = urlRes.value.trim().replace(/\/$/, "");
  if (!newUrl) return false;

  var tokenRes = { value: currentToken };
  var ok2 = Services.prompt.prompt(win, t("config.title"),
    t("config.token"), tokenRes, null, {});
  if (!ok2) return false;
  var newToken = tokenRes.value.trim();
  if (!newToken) return false;

  Zotero.Prefs.set(PREF_URL,   newUrl,   true);
  Zotero.Prefs.set(PREF_TOKEN, newToken, true);
  zalert(win, t("config.saved"));
  return true;
}

// ── Extra field ───────────────────────────────────────────────────────────────

function getReadeckIdFromExtra(item) {
  var extra = item.getField("extra") || "";
  var m = extra.match(/^readeck:\s*([a-zA-Z0-9_-]+)/m);
  return m ? m[1] : null;
}

function setReadeckIdInExtra(item, bookmarkId) {
  var extra = item.getField("extra") || "";
  if (/^readeck:/m.test(extra)) {
    extra = extra.replace(/^readeck:\s*[a-zA-Z0-9_-]*/m, "readeck: " + bookmarkId);
  } else {
    extra = "readeck: " + bookmarkId + (extra ? "\n" + extra : "");
  }
  item.setField("extra", extra);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function extractId(input) {
  input = input.trim();
  var m = input.match(/\/bookmarks\/([a-zA-Z0-9_-]+)/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]+$/.test(input)) return input;
  return null;
}

function zprompt(win, msg, def) {
  var r = { value: def || "" };
  return Services.prompt.prompt(win, "Readeck2Zotero", msg, r, null, {}) ? r.value.trim() : null;
}

function zalert(win, msg) {
  Services.prompt.alert(win, "Readeck2Zotero", msg);
}
