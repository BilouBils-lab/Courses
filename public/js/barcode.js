// Génération de codes-barres en SVG, sans bibliothèque : EAN-13 et Code 128.
// Sert à afficher les cartes de fidélité à la caisse.

/* ---------------------------------------------------------------- EAN-13 */

const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const EAN_G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const EAN_R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

function eanCheckDigit(twelve) {
  const sum = [...twelve].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return String((10 - (sum % 10)) % 10);
}

// Numéro EAN-13 valide (13 chiffres avec la bonne clé), ou 12 chiffres à compléter.
export function asEan13(number) {
  const digits = String(number).replace(/\s/g, '');
  if (/^\d{12}$/.test(digits)) return digits + eanCheckDigit(digits);
  if (/^\d{13}$/.test(digits) && eanCheckDigit(digits.slice(0, 12)) === digits[12]) return digits;
  return null;
}

function ean13Bits(code) {
  const first = Number(code[0]);
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (EAN_PARITY[first][i - 1] === 'L' ? EAN_L : EAN_G)[Number(code[i])];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += EAN_R[Number(code[i])];
  return bits + '101';
}

/* ---------------------------------------------------------------- Code 128 */

// Largeurs barre/espace de chaque symbole (0 à 105), puis le symbole d'arrêt.
const C128 = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232',
];
const C128_STOP = '2331112';
const START_B = 104;
const START_C = 105;
const CODE_B = 100;

// Valeurs Code 128 : jeu C (paires de chiffres, plus compact) pour un numéro
// tout en chiffres, sinon jeu B (lettres, chiffres, ponctuation).
function code128Values(text) {
  const values = [];
  if (/^\d{2,}$/.test(text)) {
    values.push(START_C);
    const even = text.length - (text.length % 2);
    for (let i = 0; i < even; i += 2) values.push(Number(text.slice(i, i + 2)));
    if (text.length % 2) values.push(CODE_B, text.charCodeAt(text.length - 1) - 32);
  } else {
    values.push(START_B);
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      if (code < 32 || code > 126) throw new Error(`Caractère non pris en charge : ${ch}`);
      values.push(code - 32);
    }
  }
  const checksum = values.reduce((sum, v, i) => sum + v * (i || 1), 0) % 103;
  values.push(checksum);
  return values;
}

function code128Bits(text) {
  let bits = '';
  const widths = code128Values(text).map((v) => C128[v]).concat(C128_STOP);
  for (const pattern of widths) {
    [...pattern].forEach((w, i) => { bits += (i % 2 ? '0' : '1').repeat(Number(w)); });
  }
  return bits;
}

/* ---------------------------------------------------------------- Rendu SVG */

// Format choisi automatiquement : EAN-13 seulement pour 13 chiffres avec une clé valide
// (un numéro de 12 chiffres n'est pas complété d'office : la clé changerait le numéro).
export function detectFormat(number) {
  const digits = String(number).replace(/\s/g, '');
  return /^\d{13}$/.test(digits) && asEan13(digits) ? 'ean13' : 'code128';
}

// Code-barres SVG (barres noires sur fond blanc, marges de silence incluses).
export function barcodeSvg(number, format = 'auto') {
  const text = String(number).trim();
  if (!text) return '';
  const fmt = format === 'auto' ? detectFormat(text) : format;
  let bits;
  if (fmt === 'ean13') {
    const code = asEan13(text);
    if (!code) throw new Error('Numéro EAN-13 invalide (13 chiffres attendus)');
    bits = ean13Bits(code);
  } else {
    bits = code128Bits(text.replace(/\s/g, ''));
  }
  const quiet = 10;
  const width = bits.length + quiet * 2;
  let rects = '';
  for (let i = 0; i < bits.length;) {
    if (bits[i] === '1') {
      let j = i;
      while (bits[j] === '1') j++;
      rects += `<rect x="${i + quiet}" y="0" width="${j - i}" height="60"/>`;
      i = j;
    } else i++;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 60" preserveAspectRatio="none" class="barcode-svg" role="img" aria-label="Code-barres ${text}"><rect width="${width}" height="60" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}
