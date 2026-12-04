export const MAX_VIDEO_SECONDS = 16;

export function videoDimensions(settings, source) {
  if (settings.scaleMode === "dimensions") return { width: settings.width, height: settings.height };
  const ratio = settings.mode === "i2va" && source ? source.width / source.height : settings.width / settings.height;
  const pixels = settings.megapixels * 1_000_000;
  if (!Number.isFinite(ratio) || ratio <= 0 || !Number.isFinite(pixels) || pixels <= 0) return null;
  return { width: Math.max(32, Math.floor(Math.sqrt(pixels * ratio) / 32) * 32), height: Math.max(32, Math.floor(Math.sqrt(pixels / ratio) / 32) * 32) };
}

export function videoFrames(seconds) {
  const maxFrames = 5 + Math.floor((MAX_VIDEO_SECONDS * 24 - 5) / 17) * 17;
  return Math.min(maxFrames, 5 + Math.max(0, Math.ceil((Math.round(seconds * 24) - 5) / 17)) * 17);
}
