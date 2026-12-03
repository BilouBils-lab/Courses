// Lecture d'un code-barres à partir d'une photo (scan de carte de fidélité).
// Safari sur iPhone ne propose pas de détecteur de codes-barres aux apps web :
// on utilise ZXing (licence Apache 2.0, voir js/vendor/ZXING-LICENSE.txt), chargé seulement au premier scan.

let zxingReady = null;

function loadZxing() {
  if (window.ZXing) return Promise.resolve(window.ZXing);
  if (!zxingReady) {
    zxingReady = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'js/vendor/zxing.min.js';
      script.onload = () => resolve(window.ZXing);
      script.onerror = () => { zxingReady = null; reject(new Error('Lecteur de code-barres indisponible (réseau ?)')); };
      document.head.appendChild(script);
    });
  }
  return zxingReady;
}

function fileToImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Photo illisible'));
    img.src = URL.createObjectURL(file);
  });
}

// Image dessinée sur un canevas (réduite à `max` px), avec rotation éventuelle.
function toCanvas(img, max, rotate = 0) {
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);
  const canvas = document.createElement('canvas');
  const turned = rotate % 180 !== 0;
  canvas.width = turned ? h : w;
  canvas.height = turned ? w : h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotate * Math.PI) / 180);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  return canvas;
}

function decodeCanvas(ZXing, canvas) {
  const { width, height } = canvas;
  const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const lum = new Uint8ClampedArray(width * height);
  for (let i = 0, j = 0; i < lum.length; i++, j += 4) {
    lum[i] = (data[j] * 299 + data[j + 1] * 587 + data[j + 2] * 114) / 1000;
  }
  const hints = new Map();
  hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
  hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [
    ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8, ZXing.BarcodeFormat.UPC_A,
    ZXing.BarcodeFormat.CODE_128, ZXing.BarcodeFormat.CODE_39, ZXing.BarcodeFormat.ITF,
    ZXing.BarcodeFormat.QR_CODE, ZXing.BarcodeFormat.DATA_MATRIX, ZXing.BarcodeFormat.PDF_417,
  ]);
  const reader = new ZXing.MultiFormatReader();
  reader.setHints(hints);
  const bitmap = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.RGBLuminanceSource(lum, width, height)));
  const result = reader.decode(bitmap);
  return { text: result.getText(), format: ZXing.BarcodeFormat[result.getBarcodeFormat()] };
}

// Lit le code d'une photo. Plusieurs essais : tailles et orientations différentes
// (carte photographiée de travers ou en mode portrait).
export async function scanCardPhoto(file) {
  const ZXing = await loadZxing();
  const img = await fileToImage(file);
  try {
    for (const max of [1600, 1000, 2400]) {
      for (const rotate of [0, 90, 270]) {
        try {
          return decodeCanvas(ZXing, toCanvas(img, max, rotate));
        } catch { /* pas trouvé : essai suivant */ }
      }
    }
    return null;
  } finally {
    URL.revokeObjectURL(img.src);
  }
}

// Format d'affichage de l'app correspondant au code lu (null : on garde la photo).
export function appFormatFor(scan) {
  if (!scan) return null;
  if (scan.format === 'EAN_13') return { format: 'ean13', number: scan.text };
  if (scan.format === 'UPC_A') return { format: 'ean13', number: `0${scan.text}` }; // UPC-A = EAN-13 commençant par 0
  if (scan.format === 'CODE_128') return { format: 'code128', number: scan.text };
  return null; // QR code, EAN-8, Code 39… : affichés en photo
}
