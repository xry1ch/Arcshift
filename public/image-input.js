export const MAX_INPUT_BYTES = 40 * 1024 * 1024;

export function isImageFile(file) {
  return file.type?.startsWith("image/") || /\.(png|jpe?g|webp|avif|gif|bmp|svg|tiff?|hei[cf]|hif)$/i.test(file.name || "");
}

export async function clipboardImage() {
  let items;
  try { items = await navigator.clipboard?.read(); } catch {
    throw new Error("Allow clipboard access or press Ctrl+V to paste the image.");
  }
  if (!items) throw new Error("Press Ctrl+V to paste the image.");
  for (const item of items) {
    const type = item.types.find((format) => format.startsWith("image/"));
    if (type) return item.getType(type);
  }
  throw new Error("No image on the clipboard. Copy an image and try again.");
}

async function isHeif(file) {
  if (/\.(hei[cf]|hif)$/i.test(file.name || "") || /^image\/hei[cf]/i.test(file.type || "")) return true;
  const header = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const text = (offset) => String.fromCharCode(...header.subarray(offset, offset + 4));
  if (header.length < 12 || text(4) !== "ftyp") return false;
  const length = Math.min(new DataView(header.buffer).getUint32(0), header.length);
  for (let offset = 8; offset + 4 <= length; offset += 4) {
    if (offset !== 12 && ["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"].includes(text(offset))) return true;
  }
  return false;
}
async function convertHeif(file) {
  const { heicTo } = await import("./vendor/heic-to.js");
  return heicTo({ blob: file, type: "image/png" });
}
export async function openImage(file, { bitmap = (blob) => createImageBitmap(blob), convert = convertHeif } = {}) {
  if (file.size > MAX_INPUT_BYTES) throw new Error("Choose an image smaller than 40 MB.");
  if (!file.size) throw new Error("This file is empty.");
  try { return { blob: file, bitmap: await bitmap(file) }; } catch {}
  if (!await isHeif(file)) throw new Error("Could not decode this image. The file may be damaged or its format unsupported.");
  try {
    const blob = await convert(file);
    return { blob, bitmap: await bitmap(blob) };
  } catch {
    throw new Error("Could not decode this HEIC/HEIF image. Try exporting it as JPG or PNG.");
  }
}
