// Tests de l'app dans un navigateur (Chromium, iPhone simulé).
// Firebase est désactivé : l'app tourne en mode local et n'écrit jamais dans la vraie base.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from './server.js';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

let server;
let browser;

before(async () => {
  server = await startServer();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// Nouveau téléphone simulé, avec un état de départ optionnel (localStorage).
async function phone({ device = 'iPhone 13', seed = null } = {}) {
  const ctx = await browser.newContext({ ...devices[device], serviceWorkers: 'block', acceptDownloads: true });
  await ctx.route('**/firebase-config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  if (seed) {
    await ctx.addInitScript((data) => {
      if (localStorage.getItem('test.seeded')) return;
      localStorage.setItem('test.seeded', '1');
      for (const [k, v] of Object.entries(data)) localStorage.setItem(k, JSON.stringify(v));
    }, seed);
  }
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(server.url);
  await page.waitForSelector('#input');
  return { ctx, page, errors };
}

const add = async (page, text) => { await page.fill('#input', text); await page.press('#input', 'Enter'); await page.waitForTimeout(150); };
const blur = (page) => page.evaluate(() => document.activeElement?.blur());
const itemNames = (page) => page.$$eval('.item:not(.checked) .item-name, .item:not(.checked) .tile-name', (e) => e.map((x) => x.textContent));
const groups = (page) => page.$$eval('.group:not(.done-group)', (g) => g.map((x) => x.querySelector('.group-label').textContent));
const groupOf = (page, name) => page.evaluate((n) => [...document.querySelectorAll('.item')]
  .find((i) => i.textContent.includes(n))?.closest('.group')?.querySelector('.group-label')?.textContent, name);

test('ajout de plusieurs articles, rangés par rayon', async () => {
  const { ctx, page, errors } = await phone();
  await add(page, 'du lait, 2 baguettes et du jambon');
  await blur(page);
  assert.deepEqual((await itemNames(page)).sort(), ['Baguettes', 'Jambon', 'Lait']);
  assert.equal(await groupOf(page, 'Jambon'), 'Charcuterie');
  assert.equal(await page.textContent('.item:has-text("Baguettes") .qty'), '2');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('cocher un article puis annuler', async () => {
  const { ctx, page, errors } = await phone();
  await add(page, 'lait, pain');
  await blur(page);
  await page.locator('.item-inner', { hasText: 'Lait' }).tap();
  await page.waitForTimeout(500);
  assert.deepEqual(await page.$$eval('.item.checked .item-name', (e) => e.map((x) => x.textContent)), ['Lait']);
  assert.match(await page.textContent('#undo-label'), /Lait.*caddie/);
  await page.click('#undo-btn');
  await page.waitForTimeout(300);
  assert.equal(await page.$$eval('.item.checked', (e) => e.length), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('catalogue : ajouter, retirer, « Terminé » toujours visible', async () => {
  const { ctx, page, errors } = await phone();
  await page.click('#btn-catalog');
  await page.click('.cat-tile[data-name="Café"]');
  await page.click('.cat-tile[data-name="Lait"]');
  await page.click('.cat-tile[data-name="Lait"]'); // retouché : retiré
  await page.evaluate(() => { const s = document.getElementById('catalog-sheet'); s.scrollTop = s.scrollHeight; });
  const box = await page.locator('#catalog-sheet button[type=submit]').boundingBox();
  assert.ok(box.y >= 0 && box.y < 200, `« Terminé » visible en haut (y=${box.y})`);
  await page.click('#catalog-sheet button[type=submit]');
  assert.deepEqual(await itemNames(page), ['Café']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('vue en tuiles avec icône et note', async () => {
  const seed = { 'courses.items': [{ id: 'a', name: 'Basilic', qty: '', note: 'en pot', category: 'fruits', checked: false, createdAt: 1, updatedAt: 1 }] };
  const { ctx, page, errors } = await phone({ seed });
  await page.click('#btn-view');
  assert.equal(await page.textContent('.tile-emoji'), '🌿');
  assert.match(await page.textContent('.tile-note'), /en pot/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('rayon masqué : ses articles passent dans « Autre »', async () => {
  const { ctx, page, errors } = await phone();
  await add(page, 'couches, lait');
  await blur(page);
  await page.click('#btn-settings');
  await page.click('#btn-order');
  await page.click('#order-list [data-toggle="bebe"]');
  await page.click('#order-sheet button[type=submit]');
  assert.equal(await groupOf(page, 'Couches'), 'Autre');
  assert.ok(!(await groups(page)).includes('Bébé'));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('« Rien oublié ? » propose les achats à échéance', async () => {
  const day = 864e5;
  const now = Date.now();
  const weekly = [36, 29, 22, 15, 8].map((d) => now - d * day);
  const seed = {
    'courses.history': {
      lait: { name: 'Lait', category: 'cremerie', count: 5, last: weekly[4], dates: weekly },
      pain: { name: 'Pain', category: 'boulangerie', count: 6, last: now - day, dates: [7, 5, 3, 1].map((d) => now - d * day) },
    },
  };
  const { ctx, page, errors } = await phone({ seed });
  await page.waitForSelector('#btn-forgot:not([hidden])');
  await page.click('#btn-forgot');
  const proposed = await page.$$eval('#forgot-list li strong', (e) => e.map((x) => x.textContent));
  assert.deepEqual(proposed, ['Lait']); // le pain, acheté hier, n'est pas proposé
  await page.click('#forgot-list [data-act="add"]');
  await page.waitForTimeout(500);
  await page.click('#forgot-sheet button[type=submit]');
  assert.deepEqual(await itemNames(page), ['Lait']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('carte de fidélité : le code-barres affiché est lisible par un lecteur', async () => {
  const { ctx, page, errors } = await phone();
  await page.click('#btn-cards');
  await page.click('#card-add');
  await page.fill('#card-form [name=name]', 'Supermarché');
  await page.fill('#card-form [name=number]', '4006381333931');
  await page.click('#card-form button[type=submit]');
  await page.waitForSelector('.loyalty-card .barcode-svg');
  // Lecture de la capture d'écran avec ZXing, comme une caisse.
  await page.addScriptTag({ path: new URL('../public/js/vendor/zxing.min.js', import.meta.url).pathname });
  const shot = await page.locator('.loyalty-card .barcode').screenshot();
  const read = await page.evaluate(async (b64) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data; const lum = new Uint8ClampedArray(c.width * c.height);
    for (let i = 0; i < lum.length; i++) lum[i] = d[i * 4];
    const r = new ZXing.MultiFormatReader().decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.RGBLuminanceSource(lum, c.width, c.height))));
    return `${r.getText()} ${ZXing.BarcodeFormat[r.getBarcodeFormat()]}`;
  }, shot.toString('base64'));
  assert.equal(read, '4006381333931 EAN_13');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mode « Ajouter des articles » : saisie figée en haut, liste bloquée', async () => {
  const seed = { 'courses.items': Array.from({ length: 20 }, (_, i) => ({ id: `i${i}`, name: `Article ${'abcdefghijklmnopqrst'[i]}`, qty: '', note: '', category: 'autre', checked: false, createdAt: i, updatedAt: i })) };
  const { ctx, page, errors } = await phone({ seed });
  await page.evaluate(() => window.scrollTo(0, 500));
  await page.tap('#input');
  await page.waitForTimeout(300);
  const state = await page.evaluate(() => ({
    adding: document.documentElement.classList.contains('adding'),
    locked: document.body.classList.contains('locked'),
    top: Math.round(document.getElementById('composer').getBoundingClientRect().top),
  }));
  assert.deepEqual(state, { adding: true, locked: true, top: 0 });
  await page.keyboard.type('farine');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'input'); // on peut enchaîner
  await page.click('#add-done');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('adding')), false);
  assert.equal(await page.evaluate(() => Math.round(scrollY)), 500); // position de la liste retrouvée
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('sauvegarde : export puis import sur un autre téléphone', async () => {
  const day = 864e5;
  const seed = {
    'courses.history': { lait: { name: 'Lait', category: 'cremerie', count: 4, last: Date.now(), dates: [Date.now() - 7 * day, Date.now()] } },
    'courses.cards': [{ id: 'c1', name: 'Supermarché', number: '4006381333931', format: 'auto', updatedAt: 1 }],
  };
  const a = await phone({ seed });
  await add(a.page, 'lait, pain');
  await blur(a.page);
  await a.page.click('#btn-settings');
  const [download] = await Promise.all([a.page.waitForEvent('download'), a.page.click('#btn-export')]);
  const file = join(await mkdtemp(join(tmpdir(), 'courses-')), download.suggestedFilename());
  await download.saveAs(file);
  const data = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(data.app, 'courses');
  assert.equal(data.items.length, 2);
  assert.equal(data.cards.length, 1);
  assert.equal(data.history.lait.dates.length, 2);
  await a.ctx.close();

  const b = await phone();
  await b.page.click('#btn-settings');
  await b.page.setInputFiles('#import-input', file);
  await b.page.waitForFunction(() => /importée/.test(document.getElementById('backup-status').textContent));
  await b.page.click('#settings-sheet button[type=submit]');
  assert.deepEqual((await itemNames(b.page)).sort(), ['Lait', 'Pain']);
  const stored = await b.page.evaluate(() => ({ cards: JSON.parse(localStorage.getItem('courses.cards')), lait: JSON.parse(localStorage.getItem('courses.history')).lait }));
  assert.equal(stored.cards[0].number, '4006381333931');
  assert.equal(stored.lait.dates.length, 2);

  // Un fichier qui n'est pas une sauvegarde est refusé proprement.
  const bad = join(tmpdir(), 'pas-une-sauvegarde.json');
  await writeFile(bad, '{"hello": 1}');
  await b.page.click('#btn-settings');
  await b.page.setInputFiles('#import-input', bad);
  await b.page.waitForFunction(() => /⚠️/.test(document.getElementById('backup-status').textContent));
  assert.deepEqual(b.errors, []);
  await b.ctx.close();
});

test('petits écrans : pas de débordement, boutons de l\'en-tête touchables', async () => {
  for (const device of ['iPhone SE', 'iPhone 13', 'iPhone 15 Pro Max']) {
    const { ctx, page, errors } = await phone({ device });
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      hit: ['sync', 'btn-cards', 'btn-view', 'btn-settings', 'btn-catalog'].every((id) => {
        const el = document.getElementById(id); const b = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
      }),
    }));
    assert.deepEqual(r, { overflow: 0, hit: true }, device);
    assert.deepEqual(errors, [], device);
    await ctx.close();
  }
});
