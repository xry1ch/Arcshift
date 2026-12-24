const omittedKeys = new Set(["api_token", "gridImage", "animationDraftId"]);
const promptKeys = new Set([
  "prompt", "negative", "audioDescription", "systemPrompt", "triggerWord", "character_trigger", "character_info", "additional_instructions",
  "appearance_override", "clothing_override", "pose_override", "background_override",
]);

export function historySettingsWithoutInputs(settings) {
  return Object.fromEntries(Object.entries(settings ?? {}).filter(([key]) => !promptKeys.has(key))
    .map(([key, value]) => [key, value && typeof value === "object" && !Array.isArray(value)
      ? historySettingsWithoutInputs(value) : value]));
}

function captureProfile(defaults, submitted) {
  const values = {};
  for (const [key, example] of Object.entries(defaults)) {
    if (omittedKeys.has(key)) continue;
    const value = submitted?.[key];
    if (key === "loras" && Array.isArray(value)) {
      values[key] = value.slice(0, 64).filter((lora) => lora && typeof lora.name === "string")
        .map(({ name, enabled, strength, strengthClip }) => ({ name, enabled, strength, strengthClip }));
    } else if (example && typeof example === "object" && value && typeof value === "object" && !Array.isArray(value)) {
      values[key] = captureProfile(example, value);
    } else if (["string", "boolean", "number"].includes(typeof example) && typeof value === typeof example) {
      values[key] = value;
    }
  }
  return values;
}

const seedWasUsed = (seed) => Number.isSafeInteger(seed) && seed >= 0;
const fixSeed = (target, seed) => {
  if (target && seedWasUsed(seed)) Object.assign(target, { seed, randomSeed: false });
};

export function captureSavedImage(panel, defaults, submitted, built, seeds, rememberInputs) {
  const { prompt: graph } = built;
  const settings = captureProfile(defaults, submitted);
  const postSeedUsed = graph.enhance_audio || graph.upscale || graph.video_effects?.inputs.grain || ["ArcshiftLowQualityImage", "ArcshiftLowQualityVideo"].includes(graph.processed?.class_type);
  if (panel === "post") {
    if (postSeedUsed) fixSeed(settings.post, seeds.seed);
    fixSeed(settings.post?.finish, seeds.finishSeed);
  } else {
    fixSeed(settings, seeds.seed);
    fixSeed(settings.lm, seeds.lmSeed);
    fixSeed(settings.finish, seeds.finishSeed);
  }
  const seed = panel === "post" && !postSeedUsed ? seeds.finishSeed : seeds.seed;
  const workspaceId = panel === "pruna" ? (submitted.mode === "edit" ? "h3-edit" : "h3-generation") : panel === "qwen" ? "qwen-edit" : panel;
  return { workspaceId, panel, seed: seedWasUsed(seed) ? seed : null,
    settings: rememberInputs ? settings : historySettingsWithoutInputs(settings) };
}

function outputMedia({ filename, subfolder = "", type } = {}) {
  if (type !== "output" || typeof filename !== "string" || !/\.(png|jpe?g|webp|gif|bmp|tiff?|avif|mp4|mov|webm|mkv|avi)$/i.test(filename)
    || /[\\/:\0]/.test(filename) || typeof subfolder !== "string" || /[:\0]/.test(subfolder)
    || /^[\\/]/.test(subfolder) || subfolder.split(/[\\/]/).some((part) => part === "..")) return null;
  const video = /\.(mp4|mov|webm|mkv|avi)$/i.test(filename);
  return { filename, subfolder, type, ...(video && { media_type: "video" }) };
}

export function savedImageEntry(id, capture, output, savedAt = Date.now()) {
  if (!capture?.settings || !Array.isArray(output?.images)) return null;
  const images = output.images.map((image) => image && outputMedia(image)).filter(Boolean);
  return images.length ? { ...capture, id, image: images[0], imageCount: images.length, savedAt } : null;
}
