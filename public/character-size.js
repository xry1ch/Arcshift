import { processingSize } from "./mask-tools.js";

export const PHOTO_REMIX_MEGAPIXELS = ["0.5", "1", "2"];

export function photoRemixSize(width, height, megapixels) {
  const maxSide = 2048;
  const maxMegapixels = Number(megapixels);
  const fits = width * height <= maxMegapixels * 1_000_000 && Math.max(width, height) <= maxSide;
  return processingSize(width, height, maxMegapixels, fits ? 1 : 16, maxSide);
}
