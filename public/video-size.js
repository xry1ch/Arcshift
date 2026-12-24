export const MAX_VIDEO_SECONDS = 16;
export const MAX_PLAN_CLIPS = 64;
export const VIDEO_CONTEXTS = [22, 39, 56, 73, 90];
export const REFERENCE_LIMITS = { image: 9, video: 3, audio: 3 };
export const REFERENCE_QUALITIES = ["fast", "balanced", "quality", "native"];

const PRESET_KEYS = [
  "scaleMode", "width", "height", "megapixels", "steps", "sampler", "scheduler", "duration",
  "sparseRatio", "lowVram", "h3Cache", "unloadTextEncoder", "unloadH3",
];

export function videoPresetSettings(settings) {
  return Object.fromEntries(PRESET_KEYS.map(key => [key, settings[key]]));
}

export const videoEnhanceSetting = ({ mode }) => mode === "ref2va" ? "enhanceRefEnabled" : mode === "t2va" ? "enhanceTextEnabled" : "enhanceEnabled";

export function videoEnhanceFields({ enhanceModel, enhanceTemperature, enhanceSystemPrompt, enhanceUseFirstFrame = true, lm }) {
  return { enhanceModel, enhanceTemperature, enhanceSystemPrompt, enhanceUseFirstFrame, lm };
}

export function maxExtension(context) {
  return Math.floor((videoFrames(MAX_VIDEO_SECONDS) - context) / 24);
}

// Each supported context already contains H3's initial 5 frames.
export function extensionFrames(seconds, context) {
  return Math.min(videoFrames(MAX_VIDEO_SECONDS), context + 17 * Math.round(seconds * 24 / 17));
}

export function promptReferenceTags(prompt) {
  return [...new Set(prompt.match(/<(?:Picture|Video|Audio) \d+>/g))];
}

export function referenceTags(references) {
  const counts = { image: 0, video: 0, audio: references.filter((item) => item.kind === "video" && item.soundtrack).length };
  const labels = { image: "Picture", video: "Video", audio: "Audio" };
  let soundtrack = 0;
  return references.map(({ kind, soundtrack: sound }) => {
    const tags = [`<${labels[kind]} ${++counts[kind]}>`];
    if (kind === "video" && sound) tags.push(`<Audio ${++soundtrack}>`);
    return tags;
  });
}

export function videoDimensions(settings, source) {
  if (settings.scaleMode === "dimensions") return { width: settings.width, height: settings.height };
  const ratio = settings.mode !== "t2va" && source ? source.width / source.height : settings.width / settings.height;
  const pixels = settings.megapixels * 1_000_000;
  if (!Number.isFinite(ratio) || ratio <= 0 || !Number.isFinite(pixels) || pixels <= 0) return null;
  return { width: Math.max(32, Math.floor(Math.sqrt(pixels * ratio) / 32) * 32), height: Math.max(32, Math.floor(Math.sqrt(pixels / ratio) / 32) * 32) };
}

export function videoFrames(seconds) {
  const maxFrames = 5 + Math.floor((MAX_VIDEO_SECONDS * 24 - 5) / 17) * 17;
  return Math.min(maxFrames, 5 + Math.max(0, Math.ceil((Math.round(seconds * 24) - 5) / 17)) * 17);
}
