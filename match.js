/* Readeck2Zotero — rapprochement entre items Zotero et bookmarks Readeck.
 * Fonctions pures : aucun accès à Zotero ni au réseau. */

// En dessous de ces seuils, un titre est trop générique pour servir d'indice (« Introduction »…)
var TITLE_MIN_CHARS = 20;
var TITLE_MIN_WORDS = 4;

var TRACKING_PARAMS = /^(utm_.*|fbclid|gclid|mc_cid|mc_eid|igshid|ref|xtor)$/i;

function normalizeUrl(raw) {
  var u;
  try { u = new URL(String(raw || "").trim()); } catch(e) { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;

  var path = u.pathname;
  try { path = decodeURIComponent(path); } catch(e) {}
  path = path.replace(/\/+$/, "");

  var params = [];
  u.searchParams.forEach(function(value, key) {
    if (!TRACKING_PARAMS.test(key)) params.push(key + "=" + value);
  });
  params.sort();

  // Une page d'accueil n'identifie pas un article
  if (!path && !params.length) return null;
  return u.host.toLowerCase().replace(/^www\./, "") + path + (params.length ? "?" + params.join("&") : "");
}

function extractDoi(raw) {
  var s = String(raw || "");
  try { s = decodeURIComponent(s); } catch(e) {}
  var m = s.match(/\b10\.\d{4,9}\/[^\s?#&"<>]+/);
  if (!m) return null;
  var doi = m[0].toLowerCase(), before;
  // Retire ce que les éditeurs ajoutent au DOI dans leurs URL (/full, .pdf…)
  do {
    before = doi;
    doi = doi
      .replace(/\/(full|full-text|fulltext|pdf|epdf|abstract|html|summary|meta|references)$/, "")
      .replace(/\.(pdf|html?)$/, "")
      .replace(/[\/.,;)\]]+$/, "");
  } while (doi !== before);
  return doi;
}

function normalizeTitle(raw) {
  return String(raw || "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .normalize("NFKD").replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function isDistinctiveTitle(t) {
  return t.length >= TITLE_MIN_CHARS && t.split(" ").length >= TITLE_MIN_WORDS;
}

function buildBookmarkIndex(bookmarks) {
  var index = { byId: new Map(), byUrl: new Map(), byDoi: new Map(), byTitle: new Map() };
  function add(map, key, bookmark) {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(bookmark);
  }
  bookmarks.forEach(function(b) {
    if (!b || !b.id || b.is_deleted) return;
    index.byId.set(b.id, b);
    add(index.byUrl, normalizeUrl(b.url), b);
    add(index.byDoi, extractDoi(b.url), b);
    add(index.byTitle, normalizeTitle(b.title), b);
  });
  return index;
}

/**
 * info : { readeckId, url, doi, title }
 * Retourne null, ou { kind, sure, brokenLink, bookmarks: [...] }
 *   kind : "id" | "url" | "doi" | "title" | "partial"
 *   sure : la correspondance peut être cochée d'office
 *   brokenLink : l'item portait un identifiant Readeck qui n'existe plus
 */
function matchItem(info, index) {
  if (info.readeckId && index.byId.has(info.readeckId)) {
    return { kind: "id", sure: true, brokenLink: false, bookmarks: [index.byId.get(info.readeckId)] };
  }
  var brokenLink = !!info.readeckId;

  function result(kind, bookmarks, sure) {
    return {
      kind: kind,
      sure: sure && bookmarks.length === 1 && !brokenLink,
      brokenLink: brokenLink,
      bookmarks: bookmarks
    };
  }

  var hits = index.byUrl.get(normalizeUrl(info.url));
  if (hits) return result("url", hits, true);

  hits = index.byDoi.get(extractDoi(info.doi) || extractDoi(info.url));
  if (hits) return result("doi", hits, true);

  var title = normalizeTitle(info.title);
  if (!isDistinctiveTitle(title)) return brokenLink ? result("id", [], false) : null;

  hits = index.byTitle.get(title);
  if (hits) return result("title", hits, true);

  // Readeck garde souvent le nom du site dans le titre ; Zotero, parfois un sous-titre en plus
  hits = [];
  index.byTitle.forEach(function(bookmarks, other) {
    if ((" " + other + " ").includes(" " + title + " ") ||
        (isDistinctiveTitle(other) && (" " + title + " ").includes(" " + other + " "))) {
      hits.push.apply(hits, bookmarks);
    }
  });
  if (hits.length) return result("partial", hits.slice(0, 5), false);

  return brokenLink ? result("id", [], false) : null;
}
