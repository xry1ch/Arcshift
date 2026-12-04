import { createHash } from "node:crypto";
import { InputError } from "./workflow.mjs";
import { storagePath } from "./onboarding-storage.mjs";

export const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
export const PREPARED_ASSET_PREFIX = "arcshift-";
const legacyPreparedPrefix = "workflow-studio-";
const pngInputName = /^(?:arcshift|workflow-studio)-[a-f0-9]{64}\.png$/;
export function canonicalPreparedName(filename) {
  return filename.startsWith(legacyPreparedPrefix)
    ? PREPARED_ASSET_PREFIX + filename.slice(legacyPreparedPrefix.length)
    : filename;
}

export function inputAssetReference(name, pattern = pngInputName) {
  if (typeof name !== "string" || name.length > 1024) return null;
  const index = name.lastIndexOf("/");
  const filename = name.slice(index + 1);
  if (!pattern.test(filename)) return null;
  const subfolder = index < 0 ? "" : name.slice(0, index);
  if (!subfolder && index >= 0) return null;
  try {
    if (storagePath(subfolder, "Input folder") === subfolder) return { filename, subfolder };
  } catch { /* An invalid path cannot be a prepared input reference. */ }
  return null;
}

export async function readLimited(stream, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new InputError("Image is too large. Choose a smaller processing size.", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function pngAsset(bytes, alignment = 16) {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || bytes.toString("ascii", 12, 16) !== "IHDR") throw new InputError("Upload a PNG image.");
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (width < 16 || height < 16 || width > 16384 || height > 16384 || width % alignment || height % alignment || width * height > 16_000_000) throw new InputError("Image dimensions are unsupported. Choose a smaller processing size.");
  return { name: `${PREPARED_ASSET_PREFIX}${createHash("sha256").update(bytes).digest("hex")}.png`, width, height };
}
