// Keep a still copy in the board itself. No file links, expiring URLs or separate
// permissions. It has to fit in a save along with the stroke it may replace.
const LIMIT = 380000; // characters, including the data URL
const EDGE = 2048;

export function validImage(src) {
  return typeof src === 'string' && src.length <= LIMIT && /^data:image\/(png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src);
}

/** Keep sharp screenshots lossless when possible. Larger pictures are reduced
 *  until they fit. Browsers without a WebP encoder give us PNG instead. */
export async function readImage(file) {
  const original = new Image(), url = URL.createObjectURL(file);
  const canvas = document.createElement('canvas');
  try {
    original.src = url;
    await original.decode();
    const w = original.naturalWidth, h = original.naturalHeight;
    let scale = Math.min(1, EDGE / Math.max(w, h));
    for (;;) {
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(original, 0, 0, canvas.width, canvas.height);
      let src = canvas.toDataURL();
      if (src.length > LIMIT) src = canvas.toDataURL('image/webp', 0.88);
      if (validImage(src)) {
        const asset = { src };
        await loadImage(asset);
        return asset;
      }
      if (Math.max(canvas.width, canvas.height) <= 128) throw new Error('Could not encode image');
      scale *= 0.75;
    }
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

/** Moving, resizing and undo all reuse the same decoded pixels. */
export function loadImage(asset) {
  if (!asset.ready) {
    const image = new Image();
    image.src = asset.src;
    asset.ready = image.decode().then(() => {
      if (Math.max(image.naturalWidth, image.naturalHeight) > EDGE) throw new Error('Image too large');
      asset.image = image;
    });
  }
  return asset.ready;
}
