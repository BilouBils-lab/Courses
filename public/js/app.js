import { CATEGORIES, CATEGORY_BY_ID, guessCategory, normalize } from './categories.js';
import { LocalStore, FirebaseStore } from './store.js';
import { parseMany, capitalize } from './parse.js';
import { CATALOG, iconFor, nameKey } from './catalog.js';
import { barcodeSvg, asEan13, detectFormat } from './barcode.js';
import { scanCardPhoto, appFormatFor } from './scan.js';
import { APP_VERSION, APP_DATE } from './version.js';
import { firebaseConfig } from '../firebase-config.js';

const $ = (sel) => document.querySelector(sel);
const els = {
  list: $('#list'), empty: $('#empty'), input: $('#input'), composer: $('#composer'), chips: $('#chips'),
  sync: $('#sync'), progressLabel: $('#progress-label'), greeting: $('#greeting'),
  hero: $('#hero'), ring: $('#ring'), ringPct: $('#ring-pct'), heroBig: $('#hero-big'),
  mic: $('#mic'), siriSheet: $('#siri-sheet'),
  editSheet: $('#edit-sheet'), editForm: $('#edit-form'), editCategory: $('#edit-category'),
  settingsSheet: $('#settings-sheet'), toast: $('#toast'), toastText: $('#toast-text'), toastAction: $('#toast-action'),
};

const prefs = {
  get(key, fallback = null) {
    try { return JSON.parse(localStorage.getItem(`courses.${key}`)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) { localStorage.setItem(`courses.${key}`, JSON.stringify(value)); },
};

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);
const escapeHtml = (s = '') => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let store;
let items = [];
let itemsLoaded = false;
let inbox = [];
const highlight = new Set(); // articles à mettre en évidence au prochain affichage
const handledInbox = new Set();
let doneOpen = prefs.get('doneOpen', false);
let view = prefs.get('view', 'list'); // 'list' ou 'tiles'
let meta = {};                         // réglages partagés (ordre des rayons)

// Rayons dans l'ordre choisi pour le magasin (les rayons non classés gardent l'ordre par défaut).
function orderedCategories() {
  const order = Array.isArray(meta.categoryOrder) ? meta.categoryOrder : [];
  const rank = (c) => {
    const i = order.indexOf(c.id);
    return i === -1 ? order.length + CATEGORIES.indexOf(c) : i;
  };
  return [...CATEGORIES].sort((a, b) => rank(a) - rank(b));
}

// Rayons masqués (absents du magasin) : réglage partagé. « Autre » ne peut pas être masqué.
const hiddenSet = () => new Set((Array.isArray(meta.hiddenCategories) ? meta.hiddenCategories : []).filter((id) => id !== 'autre'));
const visibleCategories = () => { const h = hiddenSet(); return orderedCategories().filter((c) => !h.has(c.id)); };
// Rayon d'affichage d'un article : un rayon inconnu ou masqué devient « Autre ».
const displayCategory = (id) => (CATEGORY_BY_ID[id] && !hiddenSet().has(id) ? id : 'autre');

/* ---------------------------------------------------------------- Liste partagée */

function newListCode() {
  // 4 groupes de 4 caractères sans ambiguïté (pas de 0/O, 1/l…) ≈ 80 bits.
  const alphabet = '23456789abcdefghjkmnpqrstuvwxyz';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}

function parseListCode(text) {
  const m = String(text).trim().toLowerCase().match(/([a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})/);
  return m ? m[1] : null;
}

function resolveListId() {
  const fromUrl = parseListCode(new URLSearchParams(location.search).get('liste') || '');
  if (fromUrl) {
    prefs.set('listId', fromUrl);
    history.replaceState(null, '', location.pathname);
    return { id: fromUrl, joined: true };
  }
  let id = prefs.get('listId');
  if (!id) {
    id = newListCode();
    prefs.set('listId', id);
  }
  return { id, joined: false };
}

function shareUrl() {
  const url = new URL(location.href);
  url.search = `?liste=${prefs.get('listId')}`;
  url.hash = '';
  return url.toString();
}

/* ---------------------------------------------------------------- Historique */

// Historique des articles, partagé entre les téléphones de la liste (voir store.js).
let historyMap = {};
function history_() { return historyMap; }

// `count: false` : met seulement à jour le rayon (modification d'un article), sans compter un achat.
function remember(item, { count = true } = {}) {
  const key = normalize(item.name);
  const prev = historyMap[key] || { count: 0 };
  historyMap = { ...historyMap, [key]: { ...prev, name: item.name, category: item.category, count: prev.count + (count ? 1 : 0), last: Date.now() } };
  store.recordHistory(key, { name: item.name, category: item.category }, count ? 1 : 0);
}

// Première ouverture en mode partagé : l'historique propre à ce téléphone (versions
// précédentes) est ajouté à l'historique commun, une seule fois. Les restes des essais
// Siri (« Dis Siri ajoute… ») sont écartés.
function migrateLocalHistory() {
  if (store.mode !== 'shared' || prefs.get('historyShared', false)) return;
  const local = prefs.get('history', {});
  for (const [key, e] of Object.entries(local)) {
    if (!e?.name || /siri/i.test(e.name) || e.name.length > 80) continue;
    store.recordHistory(key, { name: e.name, category: e.category || guessCategory(e.name) }, Math.max(1, e.count || 1));
  }
  prefs.set('historyShared', true);
}

/* ---------------------------------------------------------------- Cartes de fidélité */

let cards = [];
let editingCard = null;
let cardPhoto = '';

const formatLabel = (fmt) => ({ ean13: 'EAN-13', code128: 'Code 128', photo: 'Photo' }[fmt] || fmt);
const spacedNumber = (n) => String(n).replace(/\s/g, '').replace(/(.{4})(?=.)/g, '$1 ');

function cardVisual(card) {
  if (card.format === 'photo') {
    return card.photo ? `<img class="card-photo" src="${card.photo}" alt="Carte ${escapeHtml(card.name)}">` : '<p class="muted">Aucune photo.</p>';
  }
  try {
    return `<div class="barcode">${barcodeSvg(card.number, card.format || 'auto')}</div>
      <p class="barcode-number">${escapeHtml(spacedNumber(card.number))}</p>`;
  } catch (err) {
    return `<p class="form-error">${escapeHtml(err.message)}</p>`;
  }
}

function renderCards() {
  const sorted = [...cards].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  let current = sorted.find((c) => c.id === prefs.get('cardId')) || sorted[0];
  $('#card-tabs').innerHTML = sorted.length > 1
    ? sorted.map((c) => `<button type="button" class="card-tab${c === current ? ' active' : ''}" data-id="${escapeHtml(c.id)}">${escapeHtml(c.name)}</button>`).join('')
    : '';
  $('#card-view').innerHTML = current
    ? `<div class="loyalty-card">
        <p class="loyalty-name">${escapeHtml(current.name)}</p>
        ${cardVisual(current)}
      </div>
      <p class="muted small-note">💡 Si la caisse lit mal le code, montez la luminosité de l'écran.</p>`
    : `<div class="empty-cards"><span>💳</span><p>Ajoutez la carte de fidélité de votre magasin pour la présenter à la caisse, même sans réseau.</p></div>`;
  $('#card-edit').hidden = !current;
  $('#card-view').dataset.id = current?.id || '';
}

function openCardForm(card) {
  editingCard = card || null;
  const f = $('#card-form').elements;
  $('#card-form-title').textContent = card ? 'Modifier la carte' : 'Nouvelle carte';
  f.name.value = card?.name || '';
  f.number.value = card?.number || '';
  f.format.value = card?.format || 'auto';
  cardPhoto = card?.photo || '';
  $('#card-delete').hidden = !card;
  $('#card-error').hidden = true;
  $('#card-scan-status').textContent = 'Photographiez le code-barres de la carte : le numéro se remplit tout seul.';
  $('#card-scan-status').className = 'scan-status';
  updateCardForm();
  els.cardsSheet.close();
  openSheet($('#card-form-sheet'));
}

function updateCardForm() {
  const f = $('#card-form').elements;
  const photo = f.format.value === 'photo';
  $('#card-number-field').hidden = photo;
  $('#card-photo-field').hidden = !photo;
  const preview = $('#card-photo-preview');
  preview.hidden = !cardPhoto;
  if (cardPhoto) preview.src = cardPhoto;
  // Aperçu du code-barres pendant la saisie.
  const number = f.number.value.trim();
  let html = '';
  if (!photo && number) {
    try {
      const fmt = f.format.value === 'auto' ? detectFormat(number) : f.format.value;
      html = `<div class="barcode">${barcodeSvg(number, fmt)}</div><p class="muted small-note">Aperçu · ${formatLabel(fmt)}</p>`;
    } catch (err) {
      html = `<p class="form-error">${escapeHtml(err.message)}</p>`;
    }
  }
  $('#card-preview').innerHTML = html;
}

// Photo réduite (1000 px de large, JPEG) : légère à enregistrer et à partager.
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(img.src);
      // Réduit jusqu'à tenir sous ~600 Ko (limite de la base : 700 Ko).
      for (const [width, quality] of [[1000, 0.8], [900, 0.65], [700, 0.55]]) {
        const scale = Math.min(1, width / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', quality);
        if (data.length < 600000 || width === 700) { resolve(data); return; }
      }
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

function setupCards() {
  const sheet = $('#cards-sheet');
  const formSheet = $('#card-form-sheet');
  if (!sheet || !formSheet) return;
  els.cardsSheet = sheet;
  for (const s of [sheet, formSheet]) s.addEventListener('click', (e) => { if (e.target === s) s.close(); });

  $('#btn-cards').addEventListener('click', () => { renderCards(); openSheet(sheet); });
  $('#card-tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-id]');
    if (!tab) return;
    prefs.set('cardId', tab.dataset.id);
    renderCards();
  });
  $('#card-add').addEventListener('click', () => openCardForm(null));
  $('#card-edit').addEventListener('click', () => openCardForm(cards.find((c) => c.id === $('#card-view').dataset.id)));

  const form = $('#card-form');
  form.elements.format.addEventListener('change', updateCardForm);
  form.elements.number.addEventListener('input', updateCardForm);
  // Scan : lecture du code-barres sur une photo, puis remplissage du formulaire.
  $('#card-scan-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const status = $('#card-scan-status');
    const say = (text, kind = '') => { status.textContent = text; status.className = `scan-status ${kind}`; };
    say('🔍 Lecture du code-barres…', 'busy');
    try {
      const scan = await scanCardPhoto(file);
      const mapped = appFormatFor(scan);
      if (mapped) {
        form.elements.format.value = mapped.format;
        form.elements.number.value = mapped.number;
        say(`✅ Code lu : ${mapped.number}`, 'ok');
      } else if (scan) {
        // Code lu mais pas redessinable par l'app (QR code…) : on affichera la photo.
        cardPhoto = await shrinkPhoto(file);
        form.elements.format.value = 'photo';
        say(`✅ ${scan.format.replace(/_/g, ' ')} détecté : la photo de la carte sera affichée à la caisse.`, 'ok');
      } else {
        say('Code-barres introuvable : réessayez plus près, bien éclairé et sans reflet, ou saisissez le numéro.', 'error');
      }
      navigator.vibrate?.(scan ? 15 : [20, 40, 20]);
    } catch (err) {
      say(err.message || 'Lecture impossible', 'error');
    }
    updateCardForm();
    if (!form.elements.name.value) form.elements.name.focus();
  });

  $('#card-photo-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try { cardPhoto = await shrinkPhoto(file); } catch { toast('Photo illisible'); }
    e.target.value = '';
    updateCardForm();
  });

  form.addEventListener('submit', (e) => {
    const f = form.elements;
    const name = f.name.value.trim();
    const format = f.format.value;
    const number = f.number.value.replace(/\s+/g, ' ').trim();
    let error = '';
    if (!name) error = 'Indiquez le nom du magasin.';
    else if (format === 'photo' && !cardPhoto) error = 'Ajoutez une photo de la carte.';
    else if (format !== 'photo' && !number) error = 'Indiquez le numéro inscrit sous le code-barres.';
    else if (format === 'ean13' && !asEan13(number)) error = 'Ce numéro n\'est pas un EAN-13 valide : choisissez « automatique » ou « Code 128 ».';
    if (error) {
      e.preventDefault();
      $('#card-error').textContent = error;
      $('#card-error').hidden = false;
      return;
    }
    const card = { id: editingCard?.id || uid(), name, format, updatedAt: Date.now() };
    if (format === 'photo') card.photo = cardPhoto; else card.number = number;
    cards = [...cards.filter((c) => c.id !== card.id), card];
    store.saveCard(card);
    prefs.set('cardId', card.id);
    setTimeout(() => { renderCards(); openSheet(sheet); }, 50);
  });
  $('#card-delete').addEventListener('click', () => {
    if (!editingCard) return;
    if (!confirm(`Supprimer la carte « ${editingCard.name} » ?`)) return;
    cards = cards.filter((c) => c.id !== editingCard.id);
    store.removeCard(editingCard.id);
    formSheet.close();
    toast('Carte supprimée');
  });

  store.subscribeCards((next) => {
    cards = next || [];
    if (sheet.open) renderCards();
  });
}

/* ---------------------------------------------------------------- Nouveaux rayons (v3.2) */

// Mise à jour unique (par téléphone, sans risque si les deux la font) après l'adaptation
// des rayons au plan du magasin : reclasse articles et historique rangés dans un ancien
// rayon trop large (« Viande & poisson », « Bébé & animaux »…) et applique le nouvel ordre.
const NEW_RAYONS = new Set(['alcool', 'poissonnerie', 'charcuterie', 'animalerie', 'papeterie', 'bazar']);
const SPLIT_RAYONS = new Set(['boucherie', 'boissons', 'bebe', 'hygiene', 'maison']);
function newRayonFor(name, category) {
  if (!SPLIT_RAYONS.has(category)) return null;
  const guess = guessCategory(name);
  if (guess === category) return null;
  if (NEW_RAYONS.has(guess) || (category === 'hygiene' && guess === 'maison')) return guess;
  return null;
}

function migrateRayons() {
  if (prefs.get('rayonsV3', false)) return;
  let moved = 0;
  for (const item of items) {
    const to = newRayonFor(item.name, item.category);
    if (to) { store.update(item.id, { category: to, updatedAt: Date.now() }); moved++; }
  }
  for (const [key, e] of Object.entries(historyMap)) {
    const to = newRayonFor(e.name, e.category);
    if (to) {
      historyMap = { ...historyMap, [key]: { ...e, category: to } };
      store.recordHistory(key, { name: e.name, category: to }, 0);
    }
  }
  // L'ordre enregistré ne connaît pas les nouveaux rayons : on applique l'ordre du magasin.
  const ids = CATEGORIES.map((c) => c.id);
  let reordered = false;
  if (Array.isArray(meta.categoryOrder) && ids.some((id) => !meta.categoryOrder.includes(id))) {
    meta = { ...meta, categoryOrder: ids };
    store.setMeta({ categoryOrder: ids });
    reordered = true;
  }
  prefs.set('rayonsV3', true);
  prefs.set('rayonsEntree1', true); // l'ordre ci-dessus est déjà celui de l'entrée 1
  if (moved) toast(`🧭 Rayons adaptés à votre magasin : ${moved} article${moved > 1 ? 's' : ''} reclassé${moved > 1 ? 's' : ''}`, '', null, 6000);
  // Redessine seulement si quelque chose a changé (ne pas interrompre un geste en cours).
  if (moved || reordered) render();
}

// Parcours depuis l'entrée 1 (v3.3) : remplace l'ordre par défaut de la v3.2 (entrée 2),
// mais pas un ordre réglé à la main.
const ORDER_ENTREE_2 = ['alcool', 'boissons', 'fruits', 'epicerie', 'sucre', 'poissonnerie', 'boucherie', 'cremerie',
  'charcuterie', 'surgeles', 'maison', 'hygiene', 'papeterie', 'boulangerie', 'bebe', 'animalerie', 'bazar', 'autre'];
function migrateEntree1() {
  if (prefs.get('rayonsEntree1', false)) return;
  const current = Array.isArray(meta.categoryOrder) ? meta.categoryOrder : null;
  if (current && current.join() === ORDER_ENTREE_2.join()) {
    const ids = CATEGORIES.map((c) => c.id);
    meta = { ...meta, categoryOrder: ids };
    store.setMeta({ categoryOrder: ids });
    render();
  }
  prefs.set('rayonsEntree1', true);
}

/* ---------------------------------------------------------------- Sauvegarde */

// Format de fichier : { app, version, exportedAt, items, history, meta, cards }.
// Seuls les champs autorisés par les règles Firestore sont gardés à l'import.
const BACKUP_VERSION = 1;
const ITEM_FIELDS = ['name', 'qty', 'note', 'category', 'checked', 'checkedBy', 'addedBy', 'createdAt', 'updatedAt'];
const HISTORY_FIELDS = ['name', 'category', 'count', 'last', 'dates'];
const CARD_FIELDS = ['name', 'number', 'format', 'photo', 'updatedAt'];
const pick = (obj, fields) => Object.fromEntries(fields.filter((f) => obj?.[f] !== undefined).map((f) => [f, obj[f]]));
const localDate = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function buildBackup() {
  return {
    app: 'courses',
    version: BACKUP_VERSION,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    items: items.map((i) => ({ id: i.id, ...pick(i, ITEM_FIELDS) })),
    history: Object.fromEntries(Object.entries(historyMap).map(([k, e]) => [k, pick(e, HISTORY_FIELDS)])),
    meta: pick(meta, ['categoryOrder', 'hiddenCategories']),
    cards: cards.map((c) => ({ id: c.id, ...pick(c, CARD_FIELDS) })),
  };
}

async function exportBackup() {
  const data = buildBackup();
  const name = `courses-sauvegarde-${localDate()}.json`;
  const file = new File([JSON.stringify(data, null, 2)], name, { type: 'application/json' });
  const summary = `${data.items.length} articles, ${Object.keys(data.history).length} dans l'historique, ${data.cards.length} carte(s)`;
  // Sur iPhone, le partage permet d'enregistrer le fichier dans Fichiers ou de l'envoyer.
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Sauvegarde Courses' });
      $('#backup-status').textContent = `✅ Sauvegarde exportée : ${summary}.`;
      prefs.set('lastBackup', Date.now());
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  $('#backup-status').textContent = `✅ Sauvegarde exportée : ${summary}.`;
  prefs.set('lastBackup', Date.now());
}

// Vérifie et nettoie un fichier de sauvegarde ; lève une erreur lisible sinon.
function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Ce fichier n\'est pas une sauvegarde valide (JSON illisible).'); }
  if (data?.app !== 'courses' || typeof data.version !== 'number') throw new Error('Ce fichier n\'est pas une sauvegarde de l\'app Courses.');
  if (data.version > BACKUP_VERSION) throw new Error('Sauvegarde créée par une version plus récente de l\'app : mettez l\'app à jour.');
  const okName = (n) => typeof n === 'string' && n.trim() && n.length <= 80;
  const itemsIn = (Array.isArray(data.items) ? data.items : [])
    .filter((i) => i && typeof i.id === 'string' && okName(i.name))
    .map((i) => ({ id: i.id, ...pick(i, ITEM_FIELDS), checked: Boolean(i.checked) }));
  const historyIn = Object.entries(data.history && typeof data.history === 'object' ? data.history : {})
    .filter(([, e]) => e && okName(e.name))
    .map(([k, e]) => [normalize(e.name), { ...pick(e, HISTORY_FIELDS), count: Number(e.count) || 0, dates: Array.isArray(e.dates) ? e.dates.filter(Number.isFinite).slice(-12) : [] }]);
  const cardsIn = (Array.isArray(data.cards) ? data.cards : [])
    .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string' && c.name.trim() && c.name.length <= 40)
    .map((c) => ({ id: c.id, ...pick(c, CARD_FIELDS) }));
  const metaIn = pick(data.meta || {}, ['categoryOrder', 'hiddenCategories']);
  for (const k of Object.keys(metaIn)) if (!Array.isArray(metaIn[k])) delete metaIn[k];
  return { items: itemsIn, history: historyIn, cards: cardsIn, meta: metaIn };
}

function applyBackup(b) {
  b.items.forEach((item) => store.add(item));          // ajoute ou remplace (même identifiant)
  b.history.forEach(([key, entry]) => {
    const merged = { ...historyMap[key], ...entry, count: Math.max(entry.count, historyMap[key]?.count || 0) };
    historyMap = { ...historyMap, [key]: merged };
    store.restoreHistory(key, merged);
  });
  b.cards.forEach((card) => store.saveCard(card));
  if (Object.keys(b.meta).length) { meta = { ...meta, ...b.meta }; store.setMeta(b.meta); }
  render();
}

function setupBackup() {
  $('#btn-export')?.addEventListener('click', exportBackup);
  $('#import-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const status = $('#backup-status');
    try {
      const backup = parseBackup(await file.text());
      const summary = `${backup.items.length} articles, ${backup.history.length} dans l'historique, ${backup.cards.length} carte(s)`;
      if (!confirm(`Importer cette sauvegarde ?\n${summary}.\nLes articles existants sont conservés ; ceux du fichier sont ajoutés ou mis à jour.`)) return;
      applyBackup(backup);
      status.textContent = `✅ Sauvegarde importée : ${summary}.`;
    } catch (err) {
      status.textContent = `⚠️ ${err.message}`;
    }
  });
  const last = prefs.get('lastBackup');
  if (last && $('#backup-status')) $('#backup-status').textContent = `Dernière sauvegarde exportée le ${new Date(last).toLocaleDateString('fr-FR')}.`;
}

/* ---------------------------------------------------------------- Rien oublié ? */

const DAY = 24 * 3600 * 1000;

// Article mis dans le caddie : on garde les 12 dernières dates d'achat.
// Deux achats à moins de 12 h d'écart comptent pour un seul (coché, décoché, recoché…).
function recordPurchase(item) {
  const key = normalize(item.name);
  const prev = historyMap[key] || { name: item.name, category: item.category, count: 1 };
  const now = Date.now();
  const dates = (prev.dates || []).filter((d) => now - d > 12 * 3600 * 1000);
  dates.push(now);
  const kept = dates.sort((a, b) => a - b).slice(-12);
  historyMap = { ...historyMap, [key]: { ...prev, name: item.name, category: item.category, dates: kept } };
  store.recordPurchase(key, { name: item.name, category: item.category }, kept);
  // Pour l'annulation : remet les dates d'avant.
  const before = prev.dates || [];
  return () => {
    historyMap = { ...historyMap, [key]: { ...(historyMap[key] || prev), dates: before } };
    store.recordPurchase(key, { name: item.name, category: item.category }, before);
  };
}

// Écart habituel entre deux achats : médiane des écarts (insensible à un oubli ponctuel).
function usualInterval(dates) {
  if (!dates || dates.length < 2) return 0;
  const gaps = dates.slice(1).map((d, i) => d - dates[i]).filter((g) => g > 12 * 3600 * 1000).sort((a, b) => a - b);
  if (!gaps.length) return 0;
  const mid = Math.floor(gaps.length / 2);
  return gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
}

const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
const days = (ms) => Math.max(1, Math.round(ms / DAY));

// Articles probablement à racheter, absents de la liste (non cochés).
function forgottenItems() {
  const inList = new Set(items.filter((i) => !i.checked).map((i) => normalize(i.name)));
  const snoozed = prefs.get('forgotSnooze', {});
  const now = Date.now();
  const out = [];
  for (const [key, e] of Object.entries(historyMap)) {
    if (!e?.name || inList.has(key) || (snoozed[key] || 0) > now) continue;
    const dates = (e.dates || []).slice().sort((a, b) => a - b);
    const lastBuy = dates[dates.length - 1] || 0;
    const interval = usualInterval(dates);
    if (interval) {
      // Rythme connu : à proposer dès 85 % de l'écart habituel.
      const ratio = (now - lastBuy) / interval;
      if (ratio >= 0.85) {
        out.push({ key, entry: e, score: ratio, interval,
          reason: `Environ tous les ${plural(days(interval), 'jour')} · dernier achat il y a ${plural(days(now - lastBuy), 'jour')}` });
      }
    } else if ((e.count || 0) >= 2) {
      // Pas encore assez d'achats : articles fréquents non utilisés depuis quelques jours.
      const since = now - Math.max(lastBuy, e.last || 0);
      if (since >= 4 * DAY) {
        out.push({ key, entry: e, score: 0.5 + Math.min(0.4, (e.count || 0) / 50), interval: 7 * DAY,
          reason: `Souvent ajouté (${e.count} fois) · pas depuis ${plural(days(since), 'jour')}` });
      }
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 15);
}

function renderForgotButton() {
  const btn = $('#btn-forgot');
  if (!btn) return;
  const list = forgottenItems();
  btn.hidden = list.length === 0;
  $('#forgot-badge').textContent = list.length;
  $('#forgot-sub').textContent = list.length
    ? `${list.slice(0, 3).map((f) => f.entry.name).join(', ')}${list.length > 3 ? '…' : ''}`
    : '';
}

function renderForgotSheet() {
  const list = forgottenItems();
  const learned = list.some((f) => (f.entry.dates || []).length >= 2);
  $('#forgot-intro').textContent = list.length
    ? (learned
      ? 'D\'après votre rythme d\'achat, ces articles sont sans doute à racheter.'
      : 'Vos articles fréquents absents de la liste. Les propositions s\'affineront au fil de vos courses, à mesure que l\'app apprend votre rythme d\'achat.')
    : '👍 Rien ne semble manquer pour l\'instant.';
  $('#forgot-all').hidden = list.length === 0;
  $('#forgot-list').innerHTML = list.map((f) => `
    <li style="--cat: ${CATEGORY_BY_ID[f.entry.category]?.color || 'var(--accent)'}" data-key="${escapeHtml(f.key)}">
      <span class="forgot-emoji">${iconFor(f.entry.name, f.entry.category)}</span>
      <span class="forgot-info"><strong>${escapeHtml(f.entry.name)}</strong><small>${escapeHtml(f.reason)}</small></span>
      <button type="button" class="forgot-skip" data-act="skip" aria-label="Pas besoin de ${escapeHtml(f.entry.name)}">Pas besoin</button>
      <button type="button" class="forgot-add" data-act="add" aria-label="Ajouter ${escapeHtml(f.entry.name)}">
        <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
    </li>`).join('');
}

function setupForgot() {
  const sheet = $('#forgot-sheet');
  const btn = $('#btn-forgot');
  if (!sheet || !btn) return;
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  btn.addEventListener('click', () => { renderForgotSheet(); openSheet(sheet); });

  const addEntry = (f) => addItem({ name: f.entry.name, qty: '', category: f.entry.category }, { silent: true });
  $('#forgot-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const key = b.closest('li').dataset.key;
    const f = forgottenItems().find((x) => x.key === key);
    if (!f) return;
    if (b.dataset.act === 'add') {
      addEntry(f);
    } else {
      // « Pas besoin » : masqué pendant la moitié de l'écart habituel (au moins 2 jours), sur ce téléphone.
      const snooze = prefs.get('forgotSnooze', {});
      snooze[key] = Date.now() + Math.max(2 * DAY, f.interval / 2);
      prefs.set('forgotSnooze', snooze);
    }
    navigator.vibrate?.(10);
    const li = b.closest('li');
    li.classList.add(b.dataset.act === 'add' ? 'added' : 'skipped');
    setTimeout(() => { renderForgotSheet(); renderForgotButton(); }, 350);
  });
  $('#forgot-all').addEventListener('click', () => {
    pushGroupUndo(forgottenItems().map((f) => addItem({ name: f.entry.name, qty: '', category: f.entry.category }, { silent: true, undo: false })));
    $('#forgot-list').querySelectorAll('li').forEach((li) => li.classList.add('added'));
    setTimeout(() => { sheet.close(); }, 400);
  });
}

function forgetSuggestion(entry) {
  const key = normalize(entry.name);
  const saved = historyMap[key];
  if (!saved) return;
  const { [key]: _, ...rest } = historyMap;
  historyMap = rest;
  store.removeHistory(key);
  renderChips();
  toast(`« ${entry.name} » retiré des suggestions`, 'Annuler', () => {
    historyMap = { ...historyMap, [key]: saved };
    store.restoreHistory(key, saved);
    renderChips();
  });
}

function suggestions(query) {
  const inList = new Set(items.filter((i) => !i.checked).map((i) => normalize(i.name)));
  const q = normalize(query);
  return Object.entries(history_())
    .filter(([key]) => !inList.has(key) && (!q || key.includes(q)) && key !== q)
    .sort(([, a], [, b]) => {
      // Fréquence pondérée par la récence.
      const score = (e) => e.count / (1 + (Date.now() - e.last) / (1000 * 3600 * 24 * 30));
      return score(b) - score(a);
    })
    .slice(0, 12)
    .map(([, e]) => e);
}

function renderChips() {
  if (document.documentElement.classList.contains('adding')) {
    requestAnimationFrame(() => document.documentElement.style.setProperty('--panel-h', `${els.composer.offsetHeight}px`));
  }
  const list = suggestions(els.input.value);
  els.chips.innerHTML = list
    .map((e, i) => `<button type="button" class="chip" data-i="${i}">${CATEGORY_BY_ID[e.category]?.emoji || '🛒'} ${escapeHtml(e.name)}</button>`)
    .join('');
  els.chips.querySelectorAll('.chip').forEach((btn) => {
    // Appui long : retirer la suggestion de l'historique commun.
    let pressTimer = null;
    let longPressed = false;
    // Garde le clavier ouvert : les suggestions ne s'affichent que pendant la saisie.
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      longPressed = false;
      pressTimer = setTimeout(() => {
        longPressed = true;
        navigator.vibrate?.(20);
        forgetSuggestion(list[Number(btn.dataset.i)]);
      }, 600);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => btn.addEventListener(ev, () => clearTimeout(pressTimer)));
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      if (longPressed) { longPressed = false; return; }
      const e = list[Number(btn.dataset.i)];
      addItem({ name: e.name, qty: '', category: e.category });
      els.input.value = '';
      renderChips();
    });
  });
}

/* ---------------------------------------------------------------- Annuler */

// Pile des dernières actions faites sur ce téléphone (20 maximum), chacune avec
// sa fonction d'annulation. Le bouton « ↶ Annuler » apparaît après chaque action.
const undoStack = [];
let undoPillTimer;
const itemExists = (id) => items.some((i) => i.id === id);

function pushUndo(label, revert) {
  if (typeof revert !== 'function') return;
  undoStack.push({ label, revert });
  if (undoStack.length > 20) undoStack.shift();
  showUndoPill();
}

function showUndoPill() {
  const pill = $('#undo-pill');
  renderUndoButton();
  if (!pill) return;
  const last = undoStack[undoStack.length - 1];
  if (!last) { pill.hidden = true; return; }
  $('#undo-label').textContent = last.label;
  pill.hidden = false;
  pill.classList.remove('pop');
  void pill.offsetWidth;
  pill.classList.add('pop');
  clearTimeout(undoPillTimer);
  undoPillTimer = setTimeout(() => { pill.hidden = true; }, 6000);
}

function undoLast() {
  const action = undoStack.pop();
  if (!action) return;
  try { action.revert(); } catch (err) { console.error(err); }
  navigator.vibrate?.(15);
  if (undoStack.length) {
    showUndoPill(); // permet d'enchaîner les annulations
  } else {
    $('#undo-pill').hidden = true;
    renderUndoButton();
  }
  toast(`↶ Annulé : ${action.label}`, '', null, 2500);
}

function renderUndoButton() {
  const btn = $('#btn-undo-hero');
  if (btn) btn.hidden = undoStack.length === 0;
}

function setupUndo() {
  $('#undo-btn')?.addEventListener('click', undoLast);
  $('#btn-undo-hero')?.addEventListener('click', undoLast);
  renderUndoButton();
}

// Ajout annulé : on retire aussi l'utilisation comptée dans l'historique commun.
function unremember(item) {
  const key = normalize(item.name);
  const prev = historyMap[key];
  if (!prev) return;
  historyMap = { ...historyMap, [key]: { ...prev, count: Math.max(0, (prev.count || 1) - 1) } };
  store.recordHistory(key, { name: prev.name, category: prev.category }, -1);
}

/* ---------------------------------------------------------------- Actions */

// Ajoute un article. `id` permet un identifiant déterministe (phrases Siri traitées
// par deux téléphones en même temps : pas de doublon). `silent` évite les messages.
// `undo: false` : l'appelant regroupe lui-même l'annulation (ajout de plusieurs articles).
function addItem({ name, qty, category, id, addedBy }, { silent = false, undo = true } = {}) {
  name = capitalize(name.trim());
  if (!name) return;
  const done = (result) => {
    if (undo && result.revert) pushUndo(`« ${name} » ajouté`, result.revert);
    return result;
  };
  // Si l'article est déjà dans la liste (non coché), on met à jour au lieu de dupliquer.
  const existing = items.find((i) => !i.checked && normalize(i.name) === normalize(name));
  if (existing) {
    let revert = null;
    if (qty && qty !== existing.qty) {
      const prevQty = existing.qty || '';
      store.update(existing.id, { qty, updatedAt: Date.now() });
      revert = () => itemExists(existing.id) && store.update(existing.id, { qty: prevQty, updatedAt: Date.now() });
    }
    if (!silent) toast(`« ${name} » est déjà dans la liste`);
    highlight.add(existing.id);
    return done({ name, status: 'exists', revert });
  }
  const checkedTwin = items.find((i) => i.checked && normalize(i.name) === normalize(name));
  if (checkedTwin) {
    const before = { checked: true, qty: checkedTwin.qty || '', checkedBy: checkedTwin.checkedBy || '' };
    store.update(checkedTwin.id, { checked: false, qty: qty || checkedTwin.qty, updatedAt: Date.now() });
    remember(checkedTwin);
    highlight.add(checkedTwin.id);
    return done({ name, status: 'added', revert: () => {
      unremember(checkedTwin);
      if (itemExists(checkedTwin.id)) store.update(checkedTwin.id, { ...before, updatedAt: Date.now() });
    } });
  }
  const knownCategory = history_()[normalize(name)]?.category;
  const item = {
    id: id || uid(),
    name,
    qty: qty || '',
    note: '',
    category: category || displayCategory(knownCategory || guessCategory(name)),
    checked: false,
    addedBy: addedBy ?? prefs.get('me', ''),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  highlight.add(item.id);
  store.add(item);
  remember(item);
  return done({ name, status: 'added', revert: () => {
    unremember(item);
    if (itemExists(item.id)) store.remove(item.id);
  } });
}

// Une seule annulation pour un ajout groupé.
function pushGroupUndo(results, verb = 'ajoutés') {
  const reverts = results.filter((r) => r?.revert);
  if (!reverts.length) return;
  const label = reverts.length === 1 ? `« ${reverts[0].name} » ${verb.replace(/s$/, '')}` : `${reverts.length} articles ${verb}`;
  pushUndo(label, () => reverts.slice().reverse().forEach((r) => r.revert()));
}

// Ajoute plusieurs articles et confirme toujours ce qui s'est passé.
function addEntries(entries, prefix = '✓') {
  const results = entries.map((e) => addItem(e, { silent: true, undo: false })).filter(Boolean);
  pushGroupUndo(results);
  const added = results.filter((r) => r.status === 'added').map((r) => r.name);
  const already = results.filter((r) => r.status === 'exists').map((r) => r.name);
  const parts = [];
  if (added.length) parts.push(`${prefix} Ajouté : ${added.join(', ')}`);
  if (already.length) parts.push(`Déjà dans la liste : ${already.join(', ')}`);
  if (parts.length) toast(parts.join(' · '), '', null, 5000);
  else toast('Je n\'ai reconnu aucun article');
  renderChips();
  return results;
}

function toggle(item) {
  const restoreDates = !item.checked ? recordPurchase(item) : null;
  const before = { checked: item.checked, checkedBy: item.checkedBy || '' };
  pushUndo(item.checked ? `« ${item.name} » remis dans la liste` : `« ${item.name} » mis dans le caddie`, () => {
    restoreDates?.();
    if (itemExists(item.id)) store.update(item.id, { ...before, updatedAt: Date.now() });
  });
  store.update(item.id, {
    checked: !item.checked,
    checkedBy: !item.checked ? prefs.get('me', '') : '',
    updatedAt: Date.now(),
  });
  navigator.vibrate?.(10);
}

function removeItem(item) {
  store.remove(item.id);
  pushUndo(`« ${item.name} » supprimé`, () => store.add(item));
}

function clearChecked() {
  const done = items.filter((i) => i.checked);
  if (!done.length) return;
  store.removeMany(done.map((i) => i.id));
  pushUndo(`${done.length} article${done.length > 1 ? 's' : ''} retiré${done.length > 1 ? 's' : ''} du caddie`,
    () => done.forEach((i) => store.add(i)));
}

/* ---------------------------------------------------------------- Rendu */

const checkSvg = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

function itemHtml(item) {
  if (view === 'tiles') return tileHtml(item);
  const meta = [item.note, item.addedBy && item.addedBy !== prefs.get('me', '') ? `ajouté par ${item.addedBy}` : '']
    .filter(Boolean).map(escapeHtml).join(' · ');
  return `
    <div class="item${item.checked ? ' checked' : ''}" data-id="${escapeHtml(item.id)}">
      <div class="item-del">Supprimer</div>
      <div class="item-inner" role="button" tabindex="0" aria-pressed="${item.checked}">
        <span class="check">${checkSvg}</span>
        <span class="item-text">
          <div class="item-name">${escapeHtml(item.name)}</div>
          ${meta ? `<div class="item-meta">${meta}</div>` : ''}
        </span>
        ${item.qty ? `<span class="qty">${escapeHtml(item.qty)}</span>` : ''}
      </div>
    </div>`;
}

function render() {
  const todo = items.filter((i) => !i.checked);
  const done = items.filter((i) => i.checked).sort((a, b) => b.updatedAt - a.updatedAt);
  const byName = (a, b) => a.createdAt - b.createdAt;

  let html = '';
  const wrap = (inner) => (view === 'tiles' ? `<div class="tiles-grid">${inner}</div>` : inner);
  for (const cat of visibleCategories()) {
    const group = todo.filter((i) => displayCategory(i.category) === cat.id).sort(byName);
    if (!group.length) continue;
    html += `<section class="group" style="--cat: ${cat.color}">
      <div class="group-head"><span class="emoji">${cat.emoji}</span><span class="group-label">${cat.label}</span><span class="count">${group.length}</span></div>
      ${wrap(group.map(itemHtml).join(''))}
    </section>`;
  }
  if (done.length) {
    html += `<section class="group done-group${doneOpen ? ' open' : ''}">
      <div class="group-head" style="padding-bottom:0">
        <button type="button" class="done-toggle" data-action="toggle-done" style="padding:0">
          <svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg> Dans le caddie (${done.length})
        </button>
        <button type="button" data-action="clear">Tout retirer</button>
      </div>
      <div style="height:6px"></div>
      ${wrap(done.map(itemHtml).join(''))}
    </section>`;
  }
  els.list.innerHTML = html;
  els.list.classList.toggle('tiles', view === 'tiles');
  renderForgotButton();
  if ($('#catalog-sheet')?.open) renderCatalog();
  // Met en évidence les articles qui viennent d'être ajoutés et fait défiler jusqu'à eux.
  let first = null;
  for (const id of highlight) {
    const node = els.list.querySelector(`.item[data-id="${CSS.escape(id)}"]`);
    if (!node) continue;
    node.classList.add('flash');
    first = first || node;
    highlight.delete(id);
  }
  first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  els.empty.hidden = items.length > 0;

  const total = items.length;
  const pct = total ? Math.round((done.length / total) * 100) : 0;
  if (els.hero) {
    els.hero.hidden = total === 0;
    els.ring.style.setProperty('--pct', pct);
    els.ringPct.textContent = `${pct}%`;
    els.hero.classList.toggle('complete', total > 0 && todo.length === 0);
    els.heroBig.textContent = todo.length === 0 ? 'Tout est pris 🎉' : `${todo.length} à prendre`;
  }
  els.progressLabel.textContent = !total ? ''
    : todo.length === 0 ? `${total} article${total > 1 ? 's' : ''} dans le caddie`
    : `${done.length} dans le caddie sur ${total}`;
  els.composer.classList.toggle('list-empty', total === 0);
}

function tileHtml(item) {
  const by = item.addedBy && item.addedBy !== prefs.get('me', '') ? item.addedBy : '';
  return `
    <div class="item tile${item.checked ? ' checked' : ''}" data-id="${escapeHtml(item.id)}">
      <div class="item-inner" role="button" tabindex="0" aria-pressed="${item.checked}" aria-label="${escapeHtml(item.name)}">
        <span class="tile-emoji">${iconFor(item.name, item.category)}</span>
        <span class="tile-name">${escapeHtml(item.name)}</span>
        ${item.note ? `<span class="tile-note" title="${escapeHtml(item.note)}">📝 ${escapeHtml(item.note)}</span>` : ''}
        ${item.qty ? `<span class="qty tile-qty">${escapeHtml(item.qty)}</span>` : ''}
        ${by ? `<span class="tile-by" title="ajouté par ${escapeHtml(by)}">${escapeHtml(by.charAt(0).toUpperCase())}</span>` : ''}
        <span class="tile-check">${checkSvg}</span>
      </div>
    </div>`;
}

/* ---------------------------------------------------------------- Gestes */

function setupGestures() {
  let start = null;
  let pressTimer = null;
  let swiped = false;

  const getItem = (el) => {
    const node = el.closest('.item');
    return node && { node, item: items.find((i) => i.id === node.dataset.id) };
  };

  els.list.addEventListener('pointerdown', (e) => {
    const hit = getItem(e.target);
    if (!hit || !e.target.closest('.item-inner')) return;
    start = { x: e.clientX, y: e.clientY, ...hit, dx: 0, longPressed: false };
    swiped = false;
    pressTimer = setTimeout(() => {
      if (!start) return;
      start.longPressed = true;
      navigator.vibrate?.(20);
      openEdit(start.item);
    }, 500);
  });

  els.list.addEventListener('pointermove', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearTimeout(pressTimer);
    if (!swiped && Math.abs(dy) > Math.abs(dx)) return;
    if (start.node.classList.contains('tile')) return; // tuiles : pas de glisser (suppression via appui long)
    if (dx < -10) {
      swiped = true;
      start.dx = Math.max(dx, -window.innerWidth);
      start.node.classList.add('dragging');
      start.node.querySelector('.item-inner').style.transform = `translateX(${start.dx}px)`;
    }
  });

  const end = () => {
    clearTimeout(pressTimer);
    if (!start) return;
    const { node, item, dx, longPressed } = start;
    start = null;
    node.classList.remove('dragging');
    const inner = node.querySelector('.item-inner');
    if (swiped) {
      if (dx < -100) {
        inner.style.transform = 'translateX(-100%)';
        node.classList.add('leaving');
        setTimeout(() => removeItem(item), 220);
      } else {
        inner.style.transform = '';
      }
      return;
    }
    if (!longPressed && item) {
      node.classList.toggle('checked');
      setTimeout(() => toggle(item), item.checked ? 0 : 280);
    }
  };
  els.list.addEventListener('pointerup', end);
  els.list.addEventListener('pointercancel', () => {
    clearTimeout(pressTimer);
    if (start) start.node.querySelector('.item-inner').style.transform = '';
    start = null;
  });
  els.list.addEventListener('contextmenu', (e) => { if (e.target.closest('.item')) e.preventDefault(); });

  // Clavier : Entrée/Espace coche, Suppr supprime, E modifie.
  els.list.addEventListener('keydown', (e) => {
    const hit = getItem(e.target);
    if (!hit?.item) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(hit.item); }
    if (e.key === 'Delete' || e.key === 'Backspace') removeItem(hit.item);
    if (e.key === 'e') openEdit(hit.item);
  });

  els.list.addEventListener('click', (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'toggle-done') {
      doneOpen = !doneOpen;
      prefs.set('doneOpen', doneOpen);
      render();
    } else if (action === 'clear') {
      clearChecked();
    }
  });
}

/* ---------------------------------------------------------------- Feuilles */

// Bloque le défilement de la page du dessous pendant qu'un écran est ouvert.
let lockedScrollY = 0;
function openSheet(sheet) {
  if (!document.body.classList.contains('locked')) {
    lockedScrollY = window.scrollY;
    document.body.style.top = `-${lockedScrollY}px`;
    document.body.classList.add('locked');
  }
  sheet.showModal();
  sheet.scrollTop = 0;
}

function unlockIfNoSheet() {
  // Laisse le temps à un éventuel écran suivant de s'ouvrir (Partage › Siri).
  setTimeout(() => {
    if (document.querySelector('dialog[open]') || !document.body.classList.contains('locked')) return;
    if (document.documentElement.classList.contains('adding')) return; // saisie en cours
    document.body.classList.remove('locked');
    document.body.style.top = '';
    window.scrollTo(0, lockedScrollY);
  }, 0);
}
document.querySelectorAll('dialog.sheet').forEach((d) => d.addEventListener('close', unlockIfNoSheet));

// Glisser vers le bas pour fermer une fenêtre (geste habituel sur iPhone).
// Ne s'active que si la fenêtre est tout en haut de son défilement.
function setupSheetDrag(sheet) {
  let startY = 0;
  let dy = 0;
  let samples = []; // dernières positions, pour mesurer la vitesse en fin de geste
  let dragging = false;
  let armed = false;

  const reset = () => {
    sheet.style.transition = '';
    sheet.style.transform = '';
  };

  sheet.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    // Pas de glisser depuis un champ de saisie ou une liste qui défile horizontalement.
    if (e.target.closest('input, textarea, select, .voice-log')) { armed = false; return; }
    armed = sheet.scrollTop <= 0;
    dragging = false;
    dy = 0;
    startY = e.touches[0].clientY;
    samples = [];
  }, { passive: true });

  sheet.addEventListener('touchmove', (e) => {
    if (!armed) return;
    dy = e.touches[0].clientY - startY;
    if (!dragging) {
      if (dy < 6 || sheet.scrollTop > 0) { if (dy < 0) armed = false; return; }
      dragging = true;
      sheet.style.transition = 'none';
      startY = e.touches[0].clientY; // évite un saut au début du geste
      dy = 0;
    }
    e.preventDefault(); // la fenêtre suit le doigt au lieu de défiler
    samples.push({ y: dy, t: e.timeStamp });
    samples = samples.filter((sm) => e.timeStamp - sm.t < 120);
    sheet.style.transform = `translateY(${Math.max(0, dy)}px)`;
  }, { passive: false });

  const end = (e) => {
    if (!dragging) { armed = false; return; }
    dragging = false;
    armed = false;
    // Vitesse sur les ~120 dernières ms (px/ms) : un « coup » rapide vers le bas ferme.
    const first = samples[0];
    const last = samples[samples.length - 1];
    const velocity = first && last && last.t > first.t ? (last.y - first.y) / (last.t - first.t) : 0;
    const closeIt = dy > 120 || (dy > 30 && velocity > 0.45);
    sheet.style.transition = 'transform .22s cubic-bezier(.2, .8, .2, 1)';
    if (closeIt) {
      sheet.style.transform = 'translateY(105%)';
      setTimeout(() => { sheet.close(); reset(); }, 200);
      navigator.vibrate?.(8);
    } else {
      sheet.style.transform = '';
      setTimeout(reset, 230);
    }
  };
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);
  sheet.addEventListener('close', reset);
}
document.querySelectorAll('dialog.sheet').forEach(setupSheetDrag);

let editing = null;

function openEdit(item) {
  editing = item;
  const f = els.editForm.elements;
  f.name.value = item.name;
  f.qty.value = item.qty || '';
  f.note.value = item.note || '';
  // Rayons proposés : les rayons visibles (+ celui de l'article s'il est masqué).
  const current = CATEGORY_BY_ID[item.category] ? item.category : 'autre';
  els.editCategory.innerHTML = orderedCategories()
    .filter((c) => !hiddenSet().has(c.id) || c.id === current)
    .map((c) => `<option value="${c.id}">${c.emoji} ${c.label}${hiddenSet().has(c.id) ? ' (masqué)' : ''}</option>`).join('');
  f.category.value = current;
  openSheet(els.editSheet);
}

function setupSheets() {
  els.editCategory.innerHTML = CATEGORIES.map((c) => `<option value="${c.id}">${c.emoji} ${c.label}</option>`).join('');

  els.editForm.addEventListener('submit', () => {
    if (!editing) return;
    const f = els.editForm.elements;
    const patch = {
      name: capitalize(f.name.value.trim()) || editing.name,
      qty: f.qty.value.trim(),
      note: f.note.value.trim(),
      category: f.category.value,
      updatedAt: Date.now(),
    };
    const target = editing;
    const before = { name: target.name, qty: target.qty || '', note: target.note || '', category: target.category };
    store.update(target.id, patch);
    pushUndo(`« ${target.name} » modifié`, () => itemExists(target.id) && store.update(target.id, { ...before, updatedAt: Date.now() }));
    // Mémorise le rayon choisi pour les prochaines fois.
    remember({ ...editing, ...patch }, { count: false });
    editing = null;
  });
  $('#edit-delete').addEventListener('click', () => {
    if (editing) removeItem(editing);
    editing = null;
    els.editSheet.close();
  });

  // Fermer en touchant le fond.
  for (const sheet of [els.editSheet, els.settingsSheet]) {
    sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  }

  $('#btn-settings').addEventListener('click', () => {
    const shared = store.mode === 'shared';
    $('#share-on').hidden = !shared;
    $('#share-off').hidden = shared;
    $('#share-code').textContent = prefs.get('listId');
    $('#me-input').value = prefs.get('me', '');
    openSheet(els.settingsSheet);
  });

  $('#me-input').addEventListener('change', (e) => {
    prefs.set('me', e.target.value.trim());
    updateGreeting();
    render();
  });

  $('#btn-share').addEventListener('click', async () => {
    const url = shareUrl();
    if (navigator.share) {
      try { await navigator.share({ title: 'Notre liste de courses', text: 'Rejoins notre liste de courses :', url }); } catch { /* annulé */ }
    } else {
      await navigator.clipboard?.writeText(url);
      toast('Lien copié');
    }
  });

  $('#btn-join').addEventListener('click', () => {
    const code = parseListCode($('#join-input').value);
    if (!code) { toast('Code invalide'); return; }
    if (code === prefs.get('listId')) { els.settingsSheet.close(); return; }
    prefs.set('listId', code);
    location.reload();
  });
}

/* ---------------------------------------------------------------- Siri (boîte de réception) */

// Le raccourci Siri dépose la phrase dictée dans lists/{code}/inbox.
// Le premier téléphone qui la voit la transforme en articles puis la supprime.
function processInbox() {
  if (!itemsLoaded) return;
  const added = [];
  for (const msg of inbox) {
    if (handledInbox.has(msg.id)) continue;
    handledInbox.add(msg.id);
    parseMany(msg.text, { voice: true }).forEach((e, i) => {
      addItem({ ...e, id: `${msg.id}-${i}`, addedBy: 'Siri' }, { silent: true, undo: false });
      added.push(e.name);
    });
    store.removeInbox(msg.id);
  }
  if (added.length) toast(`🎙️ Siri a ajouté : ${added.join(', ')}`);
}

function siriUrl() {
  const { projectId, apiKey } = firebaseConfig;
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/lists/${prefs.get('listId')}/inbox?key=${apiKey}`;
}

const SIRI_BODY = '{"fields":{"text":{"stringValue":"TEXTE"}}}';

function setupSiri() {
  const btn = $('#btn-siri');
  if (!btn || !els.siriSheet) return;
  if (store.mode !== 'shared') { btn.hidden = true; return; }
  btn.addEventListener('click', () => {
    $('#siri-url').textContent = siriUrl();
    $('#siri-body').textContent = SIRI_BODY;
    els.settingsSheet.close();
    openSheet(els.siriSheet);
  });
  els.siriSheet.addEventListener('click', async (e) => {
    if (e.target === els.siriSheet) { els.siriSheet.close(); return; }
    const target = e.target.closest('[data-copy]');
    if (!target) return;
    const text = $(`#${target.dataset.copy}`).textContent;
    try {
      await navigator.clipboard.writeText(text);
      toast('Copié ✔');
    } catch {
      // Repli : sélection du texte pour copie manuelle.
      const range = document.createRange();
      range.selectNodeContents($(`#${target.dataset.copy}`));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      toast('Sélectionné : utilisez « Copier »');
    }
  });
}

/* ---------------------------------------------------------------- Micro */

// Le bouton 🎤 ouvre la dictée du clavier de l'iPhone (fiable, même hors ligne).
// Appui long : reconnaissance vocale de Safari, en option expérimentale.
let dictating = false; // la saisie en cours vient de la dictée : découpage « voix »

function setupMic() {
  if (!els.mic) return;
  const placeholder = els.input.placeholder;

  const addBtn = els.composer.querySelector('.add-btn');
  const AUTO_MS = 2000; // pause après la dictée avant l'ajout automatique
  let autoTimer = null;

  const cancelAuto = () => {
    clearTimeout(autoTimer);
    autoTimer = null;
    addBtn?.classList.remove('auto');
  };
  const stopDictation = () => {
    dictating = false;
    cancelAuto();
    els.input.placeholder = placeholder;
    els.mic.classList.remove('active');
  };
  els.input.addEventListener('blur', () => { if (!els.input.value.trim()) stopDictation(); });

  // Ajout automatique après une dictée : plus besoin de toucher « OK ».
  // Pendant la dictée, l'iPhone insère un caractère provisoire (U+FFFC) : il
  // signale une dictée même sans passer par le bouton 🎤, et tant qu'il est
  // présent la reconnaissance n'est pas terminée.
  els.input.addEventListener('input', () => {
    const value = els.input.value;
    const inProgress = value.includes('\uFFFC');
    if (inProgress) dictating = true;
    if (!dictating) return;
    cancelAuto();
    if (inProgress || !value.trim()) return;
    // Relance l'animation du bouton ✚ (remplissage pendant le délai).
    void addBtn?.offsetWidth;
    addBtn?.classList.add('auto');
    autoTimer = setTimeout(() => {
      autoTimer = null;
      if (els.input.value.trim()) {
        if (els.composer.requestSubmit) els.composer.requestSubmit();
        else els.composer.dispatchEvent(new Event('submit', { cancelable: true }));
      }
    }, AUTO_MS);
  });

  // Appui long : écran expérimental.
  let pressTimer = null;
  let longPressed = false;
  els.mic.addEventListener('pointerdown', () => {
    longPressed = false;
    pressTimer = setTimeout(() => { longPressed = true; navigator.vibrate?.(20); openVoiceLab(); }, 600);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => els.mic.addEventListener(ev, () => clearTimeout(pressTimer)));
  els.mic.addEventListener('contextmenu', (e) => e.preventDefault());

  els.mic.addEventListener('click', () => {
    if (longPressed) { longPressed = false; return; }
    dictating = true;
    els.mic.classList.add('active');
    els.input.placeholder = 'Touchez 🎙 sur le clavier et dictez…';
    els.input.focus();
    if (!prefs.get('dictationHintSeen', false)) {
      prefs.set('dictationHintSeen', true);
      toast('Touchez le micro 🎙 du clavier et dictez : les articles s\'ajoutent tout seuls', '', null, 7000);
    }
  });

  return stopDictation;
}

/* ---------------------------------------------------------------- Micro Safari (expérimental) */

const voiceLab = { journal: [], t0: Date.now(), rec: null, current: null, ready: false };

function voiceLog(msg) {
  voiceLab.journal.push(`${((Date.now() - voiceLab.t0) / 1000).toFixed(1)}s ${msg}`);
  if (voiceLab.journal.length > 80) voiceLab.journal.shift();
  const el = $('#voice-log');
  if (el) { el.textContent = voiceLab.journal.join('\n'); el.scrollTop = el.scrollHeight; }
}

function openVoiceLab() {
  const sheet = $('#voice-sheet');
  if (!sheet) { toast('Fermez et rouvrez l\'app pour terminer la mise à jour'); return; }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const status = $('#voice-status');
  const startBtn = $('#voice-start');
  const continuous = $('#voice-continuous');
  const interim = $('#voice-interim');

  if (!voiceLab.ready) {
    voiceLab.ready = true;
    continuous.checked = prefs.get('voiceContinuous', false);
    interim.checked = prefs.get('voiceInterim', true);
    continuous.addEventListener('change', () => { prefs.set('voiceContinuous', continuous.checked); voiceLab.rec = null; });
    interim.addEventListener('change', () => { prefs.set('voiceInterim', interim.checked); voiceLab.rec = null; });
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone;
    voiceLog(`version ${APP_VERSION}, ${standalone ? 'app installée' : 'navigateur'}, ${SR ? (window.SpeechRecognition ? 'SpeechRecognition' : 'webkitSpeechRecognition') : 'non disponible'}`);
    startBtn.addEventListener('click', () => {
      if (voiceLab.current?.started) { voiceLab.current.finish(); return; }
      if (voiceLab.current) voiceLab.current.finish({ keep: false });
      startListening();
    });
    sheet.addEventListener('close', () => voiceLab.current?.finish());
  }

  if (!SR) {
    startBtn.disabled = true;
    status.textContent = 'La reconnaissance vocale de Safari n\'est pas disponible sur cet appareil.';
  }
  voiceLog('écran ouvert');
  openSheet(sheet);

  function setListening(on) {
    startBtn.classList.toggle('listening', on);
    startBtn.textContent = on ? '⏹ Arrêter et ajouter' : '🎤 Démarrer l\'écoute';
  }

  function createRec() {
    const r = new SR();
    r.lang = 'fr-FR';
    r.interimResults = interim.checked;
    r.continuous = continuous.checked;
    const mine = () => r === voiceLab.rec;
    r.onstart = () => { voiceLog('onstart'); if (mine()) voiceLab.current?.onstart(); };
    r.onaudiostart = () => voiceLog('onaudiostart');
    r.onsoundstart = () => voiceLog('onsoundstart');
    r.onspeechstart = () => voiceLog('onspeechstart');
    r.onspeechend = () => { voiceLog('onspeechend'); if (mine()) voiceLab.current?.armSilence(); };
    r.onnomatch = () => voiceLog('onnomatch');
    r.onresult = (e) => { if (mine()) voiceLab.current?.onresult(e); };
    r.onerror = (e) => { voiceLog(`onerror ${e.error}`); if (mine()) voiceLab.current?.onerror(e); };
    r.onend = () => { voiceLog('onend'); if (mine() && voiceLab.current?.started) voiceLab.current.finish(); };
    voiceLog(`moteur créé (continu: ${r.continuous ? 'oui' : 'non'}, partiels: ${r.interimResults ? 'oui' : 'non'})`);
    return r;
  }

  function startListening() {
    const session = { finalText: '', interim: '', done: false, started: false, heard: false, timers: [] };
    voiceLab.current = session;
    let silenceTimer;
    const text = () => [session.finalText, session.interim].filter(Boolean).join(', ').trim();

    session.armSilence = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => session.finish(), continuous.checked ? 2500 : 1800);
    };
    session.onstart = () => {
      session.started = true;
      setListening(true);
      status.textContent = 'Je vous écoute…';
    };
    session.onresult = (e) => {
      let partial = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) session.finalText += (session.finalText ? ', ' : '') + r[0].transcript.trim();
        else partial += r[0].transcript;
      }
      session.interim = partial.trim();
      session.heard = true;
      voiceLog(`onresult « ${text()} »`);
      status.textContent = `« ${text()} »`;
      session.armSilence();
    };
    session.onerror = (e) => {
      if (e.error === 'aborted') return;
      session.finish({ message: `Erreur : ${e.error}` });
    };
    session.finish = ({ keep = true, message = '' } = {}) => {
      if (session.done) return;
      session.done = true;
      clearTimeout(silenceTimer);
      session.timers.forEach(clearTimeout);
      if (voiceLab.current === session) voiceLab.current = null;
      try { voiceLab.rec?.abort(); } catch { /* déjà terminé */ }
      setListening(false);
      const result = keep ? text() : '';
      voiceLog(`fin (${result ? 'texte reçu' : 'rien reçu'})`);
      if (result) {
        const entries = parseMany(result, { voice: true });
        pushGroupUndo(entries.map((entry) => addItem(entry, { silent: true, undo: false })));
        renderChips();
        status.textContent = `✅ Ajouté : ${entries.map((x) => x.name).join(', ')}`;
        return;
      }
      status.textContent = message || 'Rien entendu. Ouvrez le journal ci-dessous pour voir ce qui s\'est passé.';
    };

    session.timers.push(setTimeout(() => {
      if (!session.started) { voiceLab.rec = null; session.finish({ keep: false, message: 'Le micro ne répond pas.' }); }
    }, 4000));
    session.timers.push(setTimeout(() => { if (!session.heard) session.finish({ message: 'Rien entendu en 8 secondes.' }); }, 8000));
    session.timers.push(setTimeout(() => session.finish(), 30000));

    try {
      voiceLab.rec = voiceLab.rec || createRec();
      voiceLog('start()');
      voiceLab.rec.start();
    } catch (err) {
      voiceLog(`start() refusé : ${err.name}`);
      try {
        voiceLab.rec = createRec();
        voiceLog('start() (nouveau moteur)');
        voiceLab.rec.start();
      } catch (err2) {
        voiceLog(`start() refusé : ${err2.name}`);
        voiceLab.rec = null;
        session.finish({ keep: false, message: 'Reconnaissance vocale indisponible.' });
      }
    }
  }
}

/* ---------------------------------------------------------------- Divers */

let toastTimer;
function toast(text, actionLabel = '', action = null, duration = 4000) {
  els.toastText.textContent = text;
  els.toastAction.textContent = actionLabel;
  els.toastAction.onclick = () => { action?.(); els.toast.hidden = true; };
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, duration);
}

const SYNC_LABELS = {
  local: 'Local', synced: 'Synchronisé', pending: 'Envoi…', offline: 'Hors ligne', error: 'Erreur',
};
let syncState = 'local';

function setSync(state) {
  syncState = state;
  if ($('#sync-sheet')?.open) renderSyncSheet();
  els.sync.dataset.state = state;
  els.sync.querySelector('.sync-label').textContent = SYNC_LABELS[state] || state;
  els.sync.title = {
    local: 'Liste enregistrée sur cet appareil uniquement',
    synced: 'Liste à jour avec les autres appareils',
    pending: 'Modifications en cours d\'envoi',
    offline: 'Hors ligne : vos modifications seront envoyées au retour du réseau',
    error: 'Erreur de synchronisation (vérifiez la configuration Firebase)',
  }[state] || '';
}

/* ---------------------------------------------------------------- Fenêtre « Synchronisation » */

function timeAgo(ts) {
  if (!ts) return '';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 10) return 'à l\'instant';
  if (s < 60) return `il y a ${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  return `à ${new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
}

function renderSyncSheet() {
  const shared = store.mode === 'shared';
  const text = {
    local: 'Liste enregistrée sur cet appareil uniquement (partage non configuré).',
    synced: '✅ Liste à jour avec les autres téléphones.',
    pending: '⏳ Envoi de vos modifications en cours…',
    offline: '📴 Hors ligne : vos modifications sont gardées et seront envoyées au retour du réseau.',
    error: '⚠️ Erreur de synchronisation.',
  }[syncState] || '';
  const last = store.lastSyncedAt ? ` Dernière synchronisation : ${timeAgo(store.lastSyncedAt)}.` : '';
  $('#sync-status').textContent = text + (shared ? last : '');
  $('#btn-refresh').hidden = !shared;
  $('#btn-refresh').nextElementSibling.hidden = !shared;
}

function setupSyncSheet() {
  const sheet = $('#sync-sheet');
  if (!sheet || els.sync.tagName !== 'BUTTON') return;
  const nameInput = $('#shortcut-name');
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

  els.sync.addEventListener('click', () => {
    nameInput.value = prefs.get('shortcutName', '');
    renderSyncSheet();
    openSheet(sheet);
  });
  nameInput.addEventListener('change', () => prefs.set('shortcutName', nameInput.value.trim()));

  $('#btn-refresh').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '🔄 Actualisation…';
    try {
      await Promise.race([store.reconnect(), new Promise((r) => setTimeout(r, 8000))]);
      // Re-vérifie aussi les ajouts Siri en attente dans la boîte de réception.
      handledInbox.clear();
      processInbox();
    } catch (err) {
      console.error(err);
    }
    setTimeout(() => {
      btn.disabled = false;
      btn.textContent = '🔄 Actualiser maintenant';
      renderSyncSheet();
    }, 800);
  });

  $('#btn-run-shortcut').addEventListener('click', () => {
    const name = nameInput.value.trim() || 'Transférer les courses';
    prefs.set('shortcutName', nameInput.value.trim());
    // Ouvre l'app Raccourcis et lance le raccourci de transfert depuis Rappels.
    location.href = `shortcuts://run-shortcut?name=${encodeURIComponent(name)}`;
  });

  // Au retour dans l'app (après le raccourci), on actualise tout de suite.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && store.mode === 'shared') store.reconnect().catch(() => {});
  });
}

function updateGreeting() {
  const h = new Date().getHours();
  const hello = h < 5 || h >= 18 ? 'Bonsoir' : 'Bonjour';
  const me = prefs.get('me', '');
  els.greeting.textContent = me ? `${hello} ${me}` : hello;
}

/* ---------------------------------------------------------------- Vue liste / tuiles */

function applyView() {
  const btn = $('#btn-view');
  if (!btn) return;
  btn.classList.toggle('is-tiles', view === 'tiles');
  btn.setAttribute('aria-label', view === 'tiles' ? 'Afficher en liste' : 'Afficher en tuiles');
}

function setupView() {
  applyView();
  $('#btn-view')?.addEventListener('click', () => {
    view = view === 'tiles' ? 'list' : 'tiles';
    prefs.set('view', view);
    applyView();
    render();
  });
}

/* ---------------------------------------------------------------- Catalogue */

// Articles de la liste non cochés, indexés par nom (pour savoir ce qui est déjà ajouté).
const inListByKey = () => new Map(items.filter((i) => !i.checked).map((i) => [nameKey(i.name), i]));

function catalogTile({ name, emoji, category }, inList) {
  const item = inList.get(nameKey(name));
  return `<button type="button" class="cat-tile${item ? ' in' : ''}" style="--cat: ${CATEGORY_BY_ID[category]?.color || 'var(--accent)'}"
      data-name="${escapeHtml(name)}" data-cat="${category}">
      <span class="tile-emoji">${emoji}</span>
      <span class="tile-name">${escapeHtml(name)}</span>
      ${item?.qty ? `<span class="qty tile-qty">${escapeHtml(item.qty)}</span>` : ''}
      <span class="tile-check">${checkSvg}</span>
    </button>`;
}

function renderCatalog() {
  const body = $('#catalog-body');
  if (!body) return;
  const q = nameKey($('#catalog-search').value.trim());
  const inList = inListByKey();
  const match = (name) => !q || nameKey(name).includes(q);
  let html = '';

  // Fréquents : historique d'achats (sur cet appareil).
  if (!q) {
    const frequent = Object.values(history_())
      .sort((a, b) => b.count - a.count).slice(0, 12)
      .map((e) => ({ name: e.name, category: e.category || guessCategory(e.name), emoji: iconFor(e.name, e.category) }));
    if (frequent.length) {
      html += `<section class="cat-section"><h3>⭐ Fréquents</h3><div class="cat-grid">${frequent.map((e) => catalogTile(e, inList)).join('')}</div></section>`;
    }
  }
  let found = 0;
  for (const cat of visibleCategories()) {
    const entries = (CATALOG[cat.id] || []).filter(([name]) => match(name))
      .map(([name, emoji]) => ({ name, emoji, category: cat.id }));
    if (!entries.length) continue;
    found += entries.length;
    html += `<section class="cat-section" style="--cat: ${cat.color}"><h3>${cat.emoji} ${cat.label}</h3>
      <div class="cat-grid">${entries.map((e) => catalogTile(e, inList)).join('')}</div></section>`;
  }
  // Recherche sans résultat exact : proposer l'article tapé.
  const typed = $('#catalog-search').value.trim();
  if (typed && !Object.values(CATALOG).flat().some(([name]) => nameKey(name) === q)) {
    const category = guessCategory(typed);
    html = `<section class="cat-section"><h3>Ajouter</h3><div class="cat-grid">${catalogTile({ name: capitalize(typed), emoji: iconFor(typed, category), category }, inList)}</div></section>` + html;
  } else if (!found && !html) {
    html = '<p class="muted">Aucun article trouvé.</p>';
  }
  body.innerHTML = html;
}

function setupCatalog() {
  const sheet = $('#catalog-sheet');
  const btn = $('#btn-catalog');
  if (!sheet || !btn) return;
  const search = $('#catalog-search');
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

  btn.addEventListener('click', () => {
    search.value = '';
    renderCatalog();
    openSheet(sheet);
  });
  search.addEventListener('input', renderCatalog);
  // Entrée dans la recherche : ajoute l'article tapé au lieu de fermer l'écran.
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const typed = search.value.trim();
    if (!typed) return;
    addItem({ name: typed, qty: '', category: guessCategory(typed) }, { silent: true });
    search.value = '';
    renderCatalog();
  });
  $('#catalog-body').addEventListener('click', (e) => {
    const tile = e.target.closest('.cat-tile');
    if (!tile) return;
    const { name, cat } = tile.dataset;
    const existing = inListByKey().get(nameKey(name));
    navigator.vibrate?.(10);
    if (existing) {
      store.remove(existing.id);           // toucher à nouveau : retirer de la liste
      pushUndo(`« ${existing.name} » retiré`, () => store.add(existing));
      tile.classList.remove('in');
    } else {
      addItem({ name, qty: '', category: cat }, { silent: true });
      tile.classList.add('in');
    }
  });
}

/* ---------------------------------------------------------------- Ordre des rayons */

function renderOrder() {
  const list = $('#order-list');
  const cats = orderedCategories();
  const hidden = hiddenSet();
  const eye = '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
  const eyeOff = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10.5 10.5 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.1 4M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.5-.6 4.9-1.4M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  list.innerHTML = cats.map((c, i) => `
    <li style="--cat: ${c.color}" data-id="${c.id}" class="${hidden.has(c.id) ? 'is-hidden' : ''}">
      <span class="order-emoji">${c.emoji}</span>
      <span class="order-label"><span class="order-name">${c.label}</span>${hidden.has(c.id) ? '<small>Masqué · articles dans « Autre »</small>' : ''}</span>
      ${c.id === 'autre' ? '<span class="order-btn order-spacer"></span>' : `<button type="button" class="order-btn order-eye" data-toggle="${c.id}"
        aria-label="${hidden.has(c.id) ? 'Afficher' : 'Masquer'} ${c.label}" aria-pressed="${hidden.has(c.id)}">${hidden.has(c.id) ? eyeOff : eye}</button>`}
      <button type="button" class="order-btn" data-move="-1" ${i === 0 ? 'disabled' : ''} aria-label="Monter ${c.label}">
        <svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg></button>
      <button type="button" class="order-btn" data-move="1" ${i === cats.length - 1 ? 'disabled' : ''} aria-label="Descendre ${c.label}">
        <svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></button>
    </li>`).join('');
}

function setupOrder() {
  const sheet = $('#order-sheet');
  const btn = $('#btn-order');
  if (!sheet || !btn) return;
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  btn.addEventListener('click', () => {
    els.settingsSheet.close();
    renderOrder();
    openSheet(sheet);
  });
  $('#order-list').addEventListener('click', (e) => {
    const t = e.target.closest('[data-toggle]');
    if (t) {
      const id = t.dataset.toggle;
      const hidden = hiddenSet();
      if (hidden.has(id)) hidden.delete(id); else hidden.add(id);
      meta = { ...meta, hiddenCategories: [...hidden] };
      store.setMeta({ hiddenCategories: [...hidden] });
      renderOrder();
      render();
      navigator.vibrate?.(10);
      return;
    }
    const b = e.target.closest('[data-move]');
    if (!b) return;
    const ids = orderedCategories().map((c) => c.id);
    const id = b.closest('li').dataset.id;
    const i = ids.indexOf(id);
    const j = i + Number(b.dataset.move);
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    meta = { ...meta, categoryOrder: ids };
    store.setMeta({ categoryOrder: ids });
    renderOrder();
    render();
    // Garde le bouton sous le doigt après le déplacement.
    $(`#order-list li[data-id="${id}"] [data-move="${b.dataset.move}"]`)?.focus({ preventScroll: true });
  });
  $('#order-reset').addEventListener('click', () => {
    meta = { ...meta, categoryOrder: CATEGORIES.map((c) => c.id), hiddenCategories: [] };
    store.setMeta({ categoryOrder: meta.categoryOrder, hiddenCategories: [] });
    renderOrder();
    render();
  });
}

/* ---------------------------------------------------------------- Mode « Ajouter des articles » */

// Pendant la saisie, la zone de saisie passe en haut de l'écran et la liste est
// bloquée derrière un fond assombri : rien ne défile, donc la zone ne bouge plus
// (sur iPhone, un élément fixé en bas suit mal le clavier quand l'écran défile).
function enterAddMode() {
  const root = document.documentElement;
  if (root.classList.contains('adding')) return;
  if (!document.body.classList.contains('locked')) {
    lockedScrollY = window.scrollY;
    document.body.style.top = `-${lockedScrollY}px`;
    document.body.classList.add('locked');
  }
  root.classList.add('adding');
  requestAnimationFrame(() => root.style.setProperty('--panel-h', `${els.composer.offsetHeight}px`));
}

function exitAddMode() {
  const root = document.documentElement;
  if (!root.classList.contains('adding')) return;
  root.classList.remove('adding');
  if (!document.querySelector('dialog[open]') && document.body.classList.contains('locked')) {
    document.body.classList.remove('locked');
    document.body.style.top = '';
    window.scrollTo(0, lockedScrollY);
  }
}

/* ---------------------------------------------------------------- Clavier (iPhone) */

// Sur iPhone, quand le clavier est ouvert, Safari fait défiler une « fenêtre visible »
// plus petite que la page : les éléments fixés en bas restent derrière le clavier et
// disparaissent au défilement. On suit donc la zone réellement visible
// (visualViewport) et on recolle la zone de saisie (et le bouton Annuler) juste
// au-dessus du clavier ; les messages du haut suivent aussi la zone visible.
function setupKeyboardFollow() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  let frame = 0;
  const place = () => {
    frame = 0;
    const layoutHeight = root.clientHeight;
    const hidden = Math.max(0, Math.round(layoutHeight - (vv.offsetTop + vv.height)));
    const top = Math.max(0, Math.round(vv.offsetTop));
    // En dessous de 80 px, ce n'est pas le clavier (barres de Safari qui bougent…).
    const kb = hidden > 80 ? hidden : 0;
    root.style.setProperty('--kb', `${kb}px`);
    root.style.setProperty('--vv-top', `${kb ? top : 0}px`);
    root.classList.toggle('kb-open', kb > 0);
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
  vv.addEventListener('resize', schedule);
  vv.addEventListener('scroll', schedule);
  window.addEventListener('scroll', schedule, { passive: true });
  els.input.addEventListener('focus', () => setTimeout(schedule, 300));
  els.input.addEventListener('blur', () => setTimeout(schedule, 300));
  place();
}

/* ---------------------------------------------------------------- Thème */

const THEME_COLORS = { dark: '#0a0d0c', light: '#f3f6f4' };

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  $('#theme-color')?.setAttribute('content', THEME_COLORS[dark ? 'dark' : 'light']);
  document.querySelectorAll('[data-theme-value]').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.themeValue === theme));
  });
}

function setupTheme() {
  applyTheme(prefs.get('theme', 'dark'));
  document.querySelectorAll('[data-theme-value]').forEach((b) => b.addEventListener('click', () => {
    prefs.set('theme', b.dataset.themeValue);
    applyTheme(b.dataset.themeValue);
  }));
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme(prefs.get('theme', 'dark')));
}

/* ---------------------------------------------------------------- Mises à jour */

// Enregistré dès le démarrage, avant tout le reste : même si une autre partie de
// l'app plantait, les mises à jour continueraient d'arriver.
function setupUpdates() {
  if ('serviceWorker' in navigator) {
    // Une nouvelle version a été installée en arrière-plan : proposer de recharger.
    // (Pas de message lors de la toute première installation.)
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) toast('✨ Nouvelle version disponible', 'Recharger', () => location.reload(), 20000);
    });
    navigator.serviceWorker.register('sw.js')
      .then((reg) => {
        // Sur iPhone, l'app installée reste souvent ouverte en arrière-plan :
        // on vérifie les mises à jour à chaque retour au premier plan.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      })
      .catch((err) => console.warn('Service worker', err));
  }
}

// Affiche à l'écran les erreurs inattendues : utile pour diagnostiquer sur le téléphone.
function reportErrors() {
  const show = (msg) => toast(`⚠️ Erreur (v${APP_VERSION}) : ${String(msg).slice(0, 140)}`, '', null, 12000);
  window.addEventListener('error', (e) => show(e.message || e.error));
  window.addEventListener('unhandledrejection', (e) => show(e.reason?.message || e.reason));
}

function showVersion() {
  let el = $('#version');
  if (!el) {
    // Page plus ancienne que les scripts (cache) : on crée l'emplacement.
    el = document.createElement('p');
    el.id = 'version';
    el.className = 'version';
    els.settingsSheet?.querySelector('.sheet-body')?.prepend(el);
  }
  if (el) el.textContent = `Version ${APP_VERSION} · ${APP_DATE}`;
}

/* ---------------------------------------------------------------- Démarrage */

async function main() {
  setupUpdates();
  showVersion();
  reportErrors();
  const { joined } = resolveListId();

  if (firebaseConfig) {
    try {
      store = await FirebaseStore.create(firebaseConfig, prefs.get('listId'));
    } catch (err) {
      console.error('Firebase indisponible, passage en mode local', err);
      store = new LocalStore();
      toast('Synchronisation indisponible, liste locale utilisée');
    }
  } else {
    store = new LocalStore();
  }

  updateGreeting();
  setupGestures();
  setupSheets();

  const stopDictation = setupMic();
  els.composer.addEventListener('submit', (e) => {
    e.preventDefault();
    const value = els.input.value.replace(/\uFFFC/g, '').trim();
    // Champ vide : ✚ ouvre le clavier au lieu de ne rien faire.
    if (!value) { els.input.focus(); return; }
    const voice = dictating;
    els.input.value = '';
    stopDictation?.();
    addEntries(parseMany(value, { voice }), voice ? '🎙️' : '✓');
  });
  els.input.addEventListener('input', renderChips);
  // Bouton ✚ : ne pas retirer le focus du champ. Sinon, sur iPhone, le clavier se
  // referme au moment du toucher, la zone de saisie redescend et le toucher « rate »
  // le bouton. Garder le clavier ouvert permet aussi d'enchaîner les articles.
  const addBtn = els.composer.querySelector('.add-btn');
  addBtn?.addEventListener('pointerdown', (e) => { if (document.activeElement === els.input) e.preventDefault(); });
  addBtn?.addEventListener('mousedown', (e) => { if (document.activeElement === els.input) e.preventDefault(); });
  // Suggestions visibles uniquement pendant la saisie (ou quand la liste est vide).
  let blurTimer;
  els.input.addEventListener('focus', () => { clearTimeout(blurTimer); els.composer.classList.add('focused'); enterAddMode(); });
  els.input.addEventListener('blur', () => {
    blurTimer = setTimeout(() => {
      if (document.activeElement === els.input) return;
      els.composer.classList.remove('focused');
      exitAddMode();
    }, 200);
  });
  // Terminer la saisie : bouton « Terminé » ou toucher la liste assombrie.
  const finishAdding = (e) => { e.preventDefault(); els.input.blur(); };
  $('#add-done')?.addEventListener('pointerdown', (e) => e.preventDefault());
  $('#add-done')?.addEventListener('click', finishAdding);
  $('#add-backdrop')?.addEventListener('click', finishAdding);
  setupTheme();
  setupKeyboardFollow();
  setupView();
  setupCatalog();
  setupOrder();
  setupSyncSheet();
  setupForgot();
  setupUndo();
  setupCards();
  setupBackup();

  render();
  renderChips();
  store.subscribe(
    (next) => { items = next; itemsLoaded = true; render(); renderChips(); processInbox(); },
    setSync,
  );
  store.subscribeInbox((messages) => { inbox = messages; processInbox(); });
  store.subscribeHistory((next) => {
    historyMap = next || {};
    renderChips();
    renderForgotButton();
    if ($('#catalog-sheet')?.open) renderCatalog();
  });
  migrateLocalHistory();
  store.subscribeMeta((next) => {
    meta = next || {};
    render();
    if ($('#order-sheet')?.open) renderOrder();
  });
  // Laisse le temps à la liste, à l'historique et aux réglages d'arriver avant de reclasser.
  setTimeout(() => { if (itemsLoaded) { migrateRayons(); migrateEntree1(); } }, 2500);
  setupSiri();

  if (joined) toast('Vous avez rejoint la liste partagée 🎉');

}

main();
