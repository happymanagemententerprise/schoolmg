// ============================================================
//  Happy Man Academy — Browser image helpers
//
//  Phone cameras produce multi-megabyte files. Resize and re-encode
//  before uploading so portraits and gate thumbprints stay small.
// ============================================================

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read this image.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not open this image.'));
    image.src = src;
  });
}

// Returns a JPEG Blob scaled to fit within `maxSize` pixels.
export async function compressImage(file, { maxSize = 900, quality = 0.84 } = {}) {
  if (!file) throw new Error('Choose an image first.');
  if (!/^image\//.test(String(file.type || ''))) throw new Error('Choose an image file.');
  const source = await readAsDataUrl(file);
  const image = await loadImage(source);
  const scale = Math.min(1, maxSize / Math.max(image.width || 1, image.height || 1));
  const width = Math.max(1, Math.round((image.width || maxSize) * scale));
  const height = Math.max(1, Math.round((image.height || maxSize) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not prepare this image.');
  context.drawImage(image, 0, 0, width, height);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw new Error('Could not prepare this image.');
  return blob;
}

export async function compressToDataUrl(file, options = {}) {
  const blob = await compressImage(file, options);
  return readAsDataUrl(blob);
}
