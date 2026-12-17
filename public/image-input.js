export const MAX_INPUT_BYTES = 40 * 1024 * 1024;
export const WATERMARK_POSITIONS = ["top-left", "top-center", "top-right", "middle-left", "center", "middle-right", "bottom-left", "bottom-center", "bottom-right"];

export function modelUpscaleSize(width, height, scale) {
  const factor = Math.min(scale, 16384 / Math.max(width, height));
  return [Math.round(width * factor), Math.round(height * factor)];
}

export function isImageFile(file) {
  return file.type?.startsWith("image/") || /\.(png|jpe?g|webp|avif|gif|bmp|svg|tiff?|hei[cf]|hif)$/i.test(file.name || "");
}

const jpegPrefixLength = "data:image/jpeg;base64,".length;

export function encodeCover(canvas, maxKiB) {
  for (const quality of [0.86, 0.7, 0.52, 0.36]) {
    const uri = canvas.toDataURL("image/jpeg", quality);
    if (uri.length <= jpegPrefixLength + maxKiB * 1024 * 4 / 3) return uri;
  }
  throw new Error("Could not save this cover. Choose a different image.");
}

export async function prepareCover(file) {
  const { bitmap } = await openImage(file);
  try {
    const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
    const canvas = Object.assign(document.createElement("canvas"), {
      width: Math.max(1, Math.round(bitmap.width * scale)),
      height: Math.max(1, Math.round(bitmap.height * scale)),
    });
    const context = canvas.getContext("2d");
    context.fillStyle = "#131418";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return encodeCover(canvas, 96);
  } finally { bitmap.close(); }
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
