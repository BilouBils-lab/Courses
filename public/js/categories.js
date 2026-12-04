// Rayons du magasin, dans l'ordre d'un parcours depuis l'entrée côté cave à vins
// (plan du magasin habituel). L'ordre et les rayons affichés se règlent dans l'app.
// Les identifiants historiques (fruits, boucherie…) sont conservés pour les articles existants.
export const CATEGORIES = [
  { id: 'alcool', color: '#c084fc', label: 'Alcool & cave à vins', emoji: '🍷', words: [
    'biere', 'vin', 'vin rouge', 'vin blanc', 'vin rose', 'rose', 'champagne', 'cremant', 'prosecco', 'cidre', 'rhum', 'whisky',
    'vodka', 'gin', 'pastis', 'ricard', 'martini', 'aperitif alcool', 'liqueur', 'cognac', 'porto', 'muscat'] },
  { id: 'boissons', color: '#2dd4bf', label: 'Boissons sans alcool', emoji: '🧃', words: [
    'eau', 'eau gazeuse', 'jus', 'jus de fruit', 'soda', 'coca', 'limonade', 'sirop', 'perrier', 'boisson',
    'lait d avoine', 'lait d amande', 'kombucha', 'ice tea', 'the glace', 'smoothie', 'compote a boire'] },
  { id: 'fruits', color: '#4ade80', label: 'Fruits & légumes', emoji: '🥦', words: [
    'pomme', 'poire', 'banane', 'orange', 'citron', 'clementine', 'mandarine', 'kiwi', 'fraise', 'framboise',
    'myrtille', 'raisin', 'peche', 'abricot', 'prune', 'cerise', 'melon', 'pasteque', 'ananas', 'mangue',
    'avocat', 'tomate', 'salade', 'laitue', 'roquette', 'mache', 'epinard', 'carotte', 'courgette', 'aubergine',
    'poivron', 'concombre', 'oignon', 'echalote', 'ail', 'pomme de terre', 'patate', 'champignon', 'brocoli',
    'chou', 'poireau', 'haricot vert', 'petits pois', 'radis', 'betterave', 'celeri', 'fenouil', 'navet',
    'potiron', 'courge', 'butternut', 'persil', 'coriandre', 'basilic', 'menthe', 'ciboulette', 'gingembre',
    'fruit', 'legume', 'herbes', 'herbe fraiche'] },
  { id: 'epicerie', color: '#fb923c', label: 'Épicerie salée', emoji: '🥫', words: [
    'pates', 'spaghetti', 'penne', 'riz', 'semoule', 'quinoa', 'lentille', 'pois chiche', 'farine', 'huile',
    'vinaigre', 'sel', 'poivre', 'epice', 'moutarde', 'mayonnaise', 'ketchup', 'sauce', 'conserve', 'thon',
    'sardine', 'mais', 'olive', 'cornichon', 'bouillon', 'soupe', 'chips', 'cacahuete', 'aperitif', 'levure',
    'chapelure', 'coulis', 'pesto', 'lait de coco', 'creme de coco', 'curry', 'paprika', 'cumin', 'herbes de provence', 'nouilles', 'gnocchi'] },
  { id: 'sucre', color: '#e879f9', label: 'Épicerie sucrée', emoji: '🍫', words: [
    'sucre', 'chocolat', 'cafe', 'the', 'tisane', 'cereale', 'muesli', 'granola', 'flocons', 'avoine',
    'confiture', 'miel', 'nutella', 'pate a tartiner', 'biscuit', 'gateau', 'compote', 'bonbon', 'madeleine',
    'cacao', 'vanille', 'gaufre', 'crepe'] },
  { id: 'poissonnerie', color: '#22d3ee', label: 'Poissonnerie', emoji: '🐟', words: [
    'poisson', 'saumon', 'saumon fume', 'thon frais', 'cabillaud', 'colin', 'lieu', 'merlu', 'truite', 'dorade',
    'bar', 'sole', 'maquereau frais', 'crevette', 'gambas', 'moule', 'huitre', 'crabe', 'calamar', 'surimi', 'sushi',
    'poisson pane', 'fruits de mer'] },
  { id: 'boucherie', color: '#f87171', label: 'Boucherie', emoji: '🥩', words: [
    'poulet', 'boeuf', 'steak', 'steak hache', 'viande', 'porc', 'veau', 'agneau', 'dinde', 'canard', 'saucisse',
    'merguez', 'chipolata', 'escalope', 'cordon bleu', 'hache', 'filet', 'cuisse', 'roti', 'cote', 'entrecote',
    'blanc de poulet', 'aiguillette'] },
  { id: 'cremerie', color: '#facc15', label: 'Crèmerie & œufs', emoji: '🧀', words: [
    'lait', 'beurre', 'creme', 'yaourt', 'yogourt', 'fromage', 'emmental', 'comte', 'mozzarella', 'parmesan',
    'feta', 'chevre', 'camembert', 'brie', 'raclette', 'ricotta', 'mascarpone', 'skyr', 'oeuf', 'oeufs',
    'fromage blanc', 'petit suisse', 'kefir', 'gruyere', 'cheddar', 'roquefort', 'reblochon', 'dessert lacte'] },
  { id: 'charcuterie', color: '#fb7185', label: 'Charcuterie', emoji: '🥓', words: [
    'jambon', 'jambon blanc', 'jambon cru', 'lardon', 'bacon', 'chorizo', 'saucisson', 'salami', 'coppa',
    'rillettes', 'pate de campagne', 'terrine', 'knacki', 'charcuterie', 'traiteur', 'pizza fraiche', 'quiche'] },
  { id: 'surgeles', color: '#38bdf8', label: 'Surgelés', emoji: '🧊', words: [
    'surgele', 'glace', 'pizza', 'frites', 'poelee', 'nuggets', 'sorbet', 'glacon', 'congele', 'batonnets'] },
  { id: 'maison', color: '#60a5fa', label: 'Droguerie & entretien', emoji: '🧽', words: [
    'lessive', 'adoucissant', 'liquide vaisselle', 'pastille lave vaisselle', 'tablette', 'eponge',
    'essuie tout', 'sac poubelle', 'javel', 'nettoyant', 'film alimentaire', 'papier aluminium', 'alu',
    'papier cuisson', 'vinaigre blanc', 'sopalin', 'papier toilette', 'pq', 'mouchoir', 'insecticide'] },
  { id: 'hygiene', color: '#a78bfa', label: 'Parfumerie & hygiène', emoji: '🧴', words: [
    'shampoing', 'shampooing', 'apres shampoing', 'gel douche', 'savon', 'dentifrice', 'brosse a dents',
    'deodorant', 'coton', 'rasoir', 'mousse a raser', 'creme hydratante', 'serviette hygienique', 'tampon',
    'demaquillant', 'fil dentaire', 'bain de bouche', 'protection', 'parfum', 'maquillage', 'creme solaire'] },
  { id: 'papeterie', color: '#cbd5e1', label: 'Papeterie', emoji: '✏️', words: [
    'stylo', 'cahier', 'crayon', 'feutre', 'enveloppe', 'scotch', 'colle', 'ramette', 'papier imprimante',
    'classeur', 'carte anniversaire', 'agenda', 'gomme', 'trousse'] },
  { id: 'boulangerie', color: '#f5a524', label: 'Boulangerie & pâtisserie', emoji: '🥖', words: [
    'pain', 'baguette', 'croissant', 'brioche', 'viennoiserie', 'pain de mie', 'biscotte', 'tortilla', 'wrap',
    'pain au chocolat', 'chocolatine', 'patisserie', 'tarte', 'eclair', 'flan patissier'] },
  { id: 'bebe', color: '#99f6e4', label: 'Bébé', emoji: '🍼', words: [
    'couche', 'lingette', 'petit pot', 'lait infantile', 'biberon', 'tetine', 'lait bebe'] },
  { id: 'animalerie', color: '#fdba74', label: 'Animalerie', emoji: '🐾', words: [
    'croquette', 'litiere', 'patee', 'chien', 'chat', 'friandise chien', 'friandise chat', 'os a macher',
    'croquette chat', 'croquette chien', 'patee chat', 'patee chien', 'litiere chat'] },
  { id: 'bazar', color: '#f472b6', label: 'Bazar & maison', emoji: '🛍️', words: [
    'chaussette', 'collant', 'tee shirt', 't shirt', 'sous vetement', 'textile', 'jouet', 'livre', 'dvd',
    'chargeur', 'cable', 'ecouteurs', 'ampoule', 'pile', 'bougie', 'allumette', 'casserole', 'poele', 'assiette',
    'verre', 'electromenager', 'deco', 'fleur', 'plante'] },
  { id: 'autre', color: '#94a3b8', label: 'Autre', emoji: '🛒', words: [] },
];

export const CATEGORY_BY_ID = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

export function normalize(text) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/œ/g, 'oe')
    .replace(/['’\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Retire un éventuel pluriel simple pour améliorer la correspondance.
function singular(word) {
  return word.length > 3 && /[sx]$/.test(word) ? word.slice(0, -1) : word;
}

// Devine le rayon d'un article. En français le mot principal vient en tête
// (« jus d'orange », « sauce tomate », « yaourt à la fraise ») : un mot-clé placé
// au début du nom l'emporte ; à égalité, le plus long gagne.
export function guessCategory(name) {
  const text = ` ${normalize(name).split(' ').map(singular).join(' ')} `;
  let best = null;
  let bestScore = 0;
  for (const cat of CATEGORIES) {
    for (const word of cat.words) {
      const w = ` ${word.split(' ').map(singular).join(' ')} `;
      const at = text.indexOf(w);
      if (at === -1) continue;
      const score = w.length + (at === 0 ? 100 : 0);
      if (score > bestScore) {
        best = cat.id;
        bestScore = score;
      }
    }
  }
  return best || 'autre';
}
