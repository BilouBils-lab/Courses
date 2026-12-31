// Tests de la logique pure de l'app (sans navigateur).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMany } from '../public/js/parse.js';
import { guessCategory, CATEGORIES } from '../public/js/categories.js';
import { iconFor, CATALOG } from '../public/js/catalog.js';
import { asEan13, detectFormat, barcodeSvg } from '../public/js/barcode.js';

const names = (text, voice = false) => parseMany(text, { voice }).map((e) => e.name + (e.qty ? ` [${e.qty}]` : ''));

test('saisie : plusieurs articles et quantités', () => {
  assert.deepEqual(names('du lait, des œufs et deux baguettes'), ['Lait', 'Œufs', 'Baguettes [2]']);
  assert.deepEqual(names('farine 500g'), ['Farine [500g]']);
  assert.deepEqual(names('steak haché x4'), ['Steak haché [4]']);
  assert.deepEqual(names('une douzaine d\'œufs'), ['Œufs [1 douzaine]']);
  assert.deepEqual(names('Des pommes de terre et trois kilos d\'oranges.'), ['Pommes de terre', 'Oranges [3 kilos]']);
});

test('dictée sans ponctuation : découpage en articles', () => {
  assert.deepEqual(names('Du lait des œufs du beurre', true), ['Lait', 'Œufs', 'Beurre']);
  assert.deepEqual(names('lait œufs beurre pain de mie', true), ['Lait', 'Œufs', 'Beurre', 'Pain de mie']);
  assert.deepEqual(names('steak haché crème fraîche', true), ['Steak haché', 'Crème fraîche']);
  assert.deepEqual(names('sauce tomate pâtes', true), ['Sauce tomate', 'Pâtes']);
  assert.deepEqual(names('vin rosé', true), ['Vin rosé']);
  assert.deepEqual(names('croquettes chat litière', true), ['Croquettes chat', 'Litière']);
  // au clavier, deux mots sans séparateur restent un seul article
  assert.deepEqual(names('lait beurre'), ['Lait beurre']);
});

test('dictée : restes de commande vocale ignorés', () => {
  assert.deepEqual(names('Dis Siri ajoute lait aux courses', true), ['Lait']);
  assert.deepEqual(names('Dis Siri ajoute aux courses', true), []);
  assert.deepEqual(names('Je voudrais du lait', true), ['Lait']);
  assert.deepEqual(names('il faut du pain puis de l\'huile d\'olive'), ['Pain', 'Huile d\'olive']);
});

test('rangement automatique par rayon', () => {
  const cases = {
    'Vin rouge': 'alcool', 'Jus d\'orange': 'boissons', 'Saumon fumé': 'poissonnerie', Jambon: 'charcuterie',
    Poulet: 'boucherie', 'Yaourt à la fraise': 'cremerie', 'Sauce tomate': 'epicerie', 'Lait de coco': 'epicerie',
    Café: 'sucre', Basilic: 'fruits', 'Croquettes chat': 'animalerie', Couches: 'bebe', Stylo: 'papeterie',
    'Papier toilette': 'maison', Dentifrice: 'hygiene', Pizza: 'surgeles', Piles: 'bazar', 'Truc inconnu': 'autre',
  };
  for (const [name, cat] of Object.entries(cases)) assert.equal(guessCategory(name), cat, name);
});

test('icônes des articles', () => {
  const cases = { Basilic: '🌿', Noix: '🥜', 'Noix de coco': '🥥', 'Lait de coco': '🥥', Beurre: '🧈', 'Beurre de cacahuète': '🥜',
    Pâtes: '🍝', 'Pâte à pizza': '🍕', 'Vin blanc': '🥂', 'Vin rouge': '🍷', 'Truc bizarre': '🛒' };
  for (const [name, icon] of Object.entries(cases)) assert.equal(iconFor(name), icon, name);
});

test('catalogue : un jeu d\'articles par rayon', () => {
  const ids = CATEGORIES.map((c) => c.id);
  assert.deepEqual(ids.filter((id) => !CATALOG[id]), []);
  assert.deepEqual(Object.keys(CATALOG).filter((k) => !ids.includes(k)), []);
});

test('codes-barres : EAN-13 et format automatique', () => {
  assert.equal(asEan13('4006381333931'), '4006381333931');
  assert.equal(asEan13('1234567890123'), null); // clé fausse
  assert.equal(asEan13('978020137962'), '9780201379624'); // clé complétée
  assert.equal(detectFormat('4006381333931'), 'ean13');
  assert.equal(detectFormat('978020137962'), 'code128'); // 12 chiffres : jamais complété d'office
  assert.equal(detectFormat('CARTE2024'), 'code128');
  assert.match(barcodeSvg('4006381333931'), /^<svg[^>]+viewBox="0 0 115 60"/); // 95 modules + 2×10 de marge
  assert.throws(() => barcodeSvg('123', 'ean13'));
});
