import { readFileSync } from "node:fs";
import { createHash, randomInt } from "node:crypto";
import { DEFAULTS, InputError, addFinishNode, boolean, number, choice, file, seed } from "./workflow.mjs";
import { PREPARED_ASSET_PREFIX, inputAssetReference, pngAsset } from "./images.mjs";
import { saveVideoInputs, enhanceAudio } from "./video-output.mjs";
import { modelUpscaleSize, WATERMARK_POSITIONS } from "./public/image-input.js";
import { GRADE_FIELDS, GRADE_PRESETS, compileGrade, gradeName } from "./public/color-suite.js";

const upscale = JSON.parse(readFileSync(new URL("./workflows/SeedVR2_Upscale.json", import.meta.url), "utf8"));
const downgrade = JSON.parse(readFileSync(new URL("./workflows/LOW QUALITY.json", import.meta.url), "utf8"));
const saved = (workflow, type) => [...workflow.nodes, ...(workflow.definitions?.subgraphs.flatMap((group) => group.nodes) || [])].find((node) => node.type === type).widgets_values_named;
const up = saved(upscale, "SeedVR2VideoUpscaler"), dit = saved(upscale, "SeedVR2LoadDiTModel"), vae = saved(upscale, "SeedVR2LoadVAEModel"), low = saved(downgrade, "ArcshiftLowQualityVideo");

export const COLOR_FIELDS = [
  { key: "exposure", label: "Exposure", min: -2, max: 2, step: 0.05, default: 0 },
  ...["brightness", "contrast", "saturation", "vibrance", "warmth", "tint", "highlights", "shadows"].map((key) => ({ key, label: key[0].toUpperCase() + key.slice(1), min: -100, max: 100, step: 1, default: 0 })),
  { key: "gamma", label: "Gamma", min: 0.2, max: 3, step: 0.05, default: 1 },
  { key: "sharpness", label: "Sharpness", min: -100, max: 100, step: 1, default: 0 },
];
export const LOW_FIELDS = ["effect_strength", "blur", "blockiness", "noise", "motion_smearing"].map((key) => ({ key, label: ({ effect_strength: "Strength", motion_smearing: "Motion smearing" })[key] || key[0].toUpperCase() + key.slice(1), min: 0, max: 100, step: 1 }));
const REPOST_LOOK = "Social Media Repost";
const COMFY_REPOST_LOOK = "Twitter repost";
export const LOW_PRESETS = { [REPOST_LOOK]: [25, 55, 10, 15], "Old phone": [50, 35, 35, 25], "Heavily reposted": [45, 85, 20, 35] };
export const UPSCALE_SCALES = Array.from({ length: 13 }, (_, index) => 1 + index / 4);
const VIDEO_EFFECTS = ["deflicker", "interpolation", "motionBlur", "colorSuite", "filmGrain"];
const OPTIMIZE_CRF = { Quality: 16, Balanced: 20, Compact: 24 };
const DEFAULT_EFFECTS = Object.fromEntries(["enhanceAudio", "upscale", "colors", "finish", ...VIDEO_EFFECTS, "downgrade", "watermark", "transitions", "optimize"].map(key => [key, false]));
const EFFECTS = Object.keys(DEFAULT_EFFECTS);
export const POST_DEFAULTS = { post: {
  effects: DEFAULT_EFFECTS, mediaType: "image", seed: up.seed, randomSeed: true,
  audioLevel: 30, audioMode: "dialogue", audioDescription: "",
  scale: 2, videoUpscaler: "seedvr2", rtxQuality: "HIGH",
  deflickerStrength: 60, targetFps: 48, shutterAngle: 180, grainAmount: 20,
  grade: { ...GRADE_PRESETS.Balanced },
  startMode: "black", startSeconds: 1, startBlack: 100, startBlur: 60,
  endMode: "black", endSeconds: 1, endBlack: 100, endBlur: 60,
  optimizePreset: "Quality",
  watermarkSize: 15, watermarkPosition: "bottom-right", watermarkOffset: 0,
  imageUpscaler: "seedvr2", upscaleModel: "",
  videoBatch: 5, colorCorrection: up.color_correction,
  temporalOverlap: 0, inputNoise: 0, latentNoise: 0,
  ditModel: dit.model, vaeModel: vae.model, device: dit.device, blocksToSwap: dit.blocks_to_swap,
  tileSize: vae.encode_tile_size, tileOverlap: vae.encode_tile_overlap,
  look: low.look === COMFY_REPOST_LOOK ? REPOST_LOOK : low.look, ...Object.fromEntries(LOW_FIELDS.map(({ key }) => [key, low[key]])),
  colors: Object.fromEntries(COLOR_FIELDS.map((field) => [field.key, field.default])),
  finish: { ...DEFAULTS.finish },
} };
export const POST_CLASSES = ["SeedVR2LoadDiTModel", "SeedVR2LoadVAEModel", "SeedVR2VideoUpscaler", "GetImageSize", "ComfyMathExpression", "JoinImageWithAlpha", "GetVideoComponents", "CreateVideo", "SaveVideo", "ArcshiftLowQualityVideo", "ArcshiftLowQualityImage", "ArcshiftImageProcessing", "ArcshiftPhotoFinish", "ArcshiftImageApproval", "ArcshiftVideoApproval", "ArcshiftSaveImageMinimal"];
export const POST_INPUT = /^(?:arcshift|workflow-studio)-[a-f0-9]{64}\.(png|mp4|mov|webm|mkv|avi)$/;
export const AUDIO_INPUT = /^arcshift-[a-f0-9]{64}\.(wav|mp3|flac)$/;
export const POST_OUTPUT = "PostProcessing";
export const MAX_POST_BYTES = 256 * 1024 * 1024;

export function postAsset(bytes, kind, mime = "") {
  if (kind === "image") return { ...pngAsset(bytes, 1), mediaType: "image" };
  if (kind === "audio") {
    let extension;
    if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE") extension = "wav";
    else if (bytes.toString("ascii", 0, 4) === "fLaC") extension = "flac";
    else if (bytes.toString("ascii", 0, 3) === "ID3" || (bytes[0] === 255 && (bytes[1] & 0xe6) === 0xe2)) extension = "mp3";
    if (!extension || bytes.length < 16) throw new InputError("Use a WAV, FLAC or MP3 audio file.");
    return { name: `${PREPARED_ASSET_PREFIX}${createHash("sha256").update(bytes).digest("hex")}.${extension}`, mediaType: kind };
  }
  if (kind !== "video" || bytes.length < 12) throw new InputError("Attach an image or a video.");
  let extension;
  if (bytes.toString("ascii", 4, 8) === "ftyp") extension = /quicktime/.test(mime) ? "mov" : "mp4";
  else if (bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) extension = /webm/.test(mime) ? "webm" : "mkv";
  else if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "AVI ") extension = "avi";
  else throw new InputError("Use an MP4, MOV, WebM, MKV or AVI video.");
  return { name: `${PREPARED_ASSET_PREFIX}${createHash("sha256").update(bytes).digest("hex")}.${extension}`, mediaType: "video", bytes: bytes.length };
}

function postEffects(config) {
  // Legacy callers may add an operation to the current bootstrap defaults.
  if (config.operation !== undefined) return { [choice(config.operation, EFFECTS, "Operation")]: true };
  const { effects } = config;
  if (!effects || typeof effects !== "object" || Array.isArray(effects)) throw new InputError("Post Processing effects are missing.");
  const entries = Object.entries(effects);
  if (entries.some(([effect]) => !EFFECTS.includes(effect))) throw new InputError("Unknown Post Processing effect.");
  for (const [effect, enabled] of entries) boolean(enabled, `${effect} effect`);
  if (!entries.some(([, enabled]) => enabled)) throw new InputError("Enable at least one Post Processing effect.");
  return Object.fromEntries(entries);
}

export function buildPostPrompt(settings, catalog, asset, watermark) {
  const config = settings?.post;
  if (!config || typeof config !== "object") throw new InputError("Post Processing settings are missing.");
  const media = choice(config.mediaType, ["image", "video"], "Media type");
  const effects = postEffects(config);
  const videoEffects = VIDEO_EFFECTS.some(key => effects[key]);
  if ((videoEffects || effects.enhanceAudio || effects.transitions || effects.optimize) && media !== "video") throw new InputError("These effects require a video.");
  if (effects.interpolation && !catalog.rife) throw new InputError("Install ComfyUI Frame Interpolation with RIFE VFI and rife49.pth, then restart ComfyUI.");
  if (media === "video" && effects.colors) throw new InputError("Image Processing accepts images.");
  if (media === "video" && effects.finish) throw new InputError("Photo Finish accepts images.");
  if (!inputAssetReference(asset?.name, POST_INPUT) || asset.mediaType !== media || (media === "image") !== asset.name.endsWith(".png")) throw new InputError("Attach a source for this media type.");
  const graph = {};
  const add = (id, class_type, inputs) => { graph[id] = { class_type, inputs }; };
  add("source", media === "video" ? "LoadVideo" : "LoadImage", { [media === "video" ? "file" : "image"]: asset.name });
  let output = ["source", 0];
  const engine = effects.upscale && (media === "video"
    ? choice(config.videoUpscaler ?? "seedvr2", ["seedvr2", "rtx"], "Video upscaler")
    : choice(config.imageUpscaler ?? "seedvr2", ["seedvr2", "model"], "Image upscaler"));
  function joinAlpha(image) {
    add("alpha", "JoinImageWithAlpha", { image, alpha: ["source", 1] });
    return ["alpha", 0];
  }
  if (media === "image" && engine !== "model") output = joinAlpha(output);
  const usesSharedSeed = engine === "seedvr2" || effects.downgrade || effects.filmGrain || effects.enhanceAudio;
  let usedSeed = 0;
  if (usesSharedSeed) {
    usedSeed = config.randomSeed === true ? randomInt(0, 2 ** 32) : seed(config.seed, config.randomSeed, "Post Processing seed");
  }
  if (effects.enhanceAudio) {
    output = enhanceAudio(graph, catalog, { video: output }, {
      level: number(config.audioLevel, "Background level", 0, 100, true) / 100,
      followMotion: choice(config.audioMode, ["dialogue", "motion"], "Background sound") === "motion",
      description: config.audioDescription,
    }, usedSeed);
  }
  if (effects.upscale) {
    const scale = choice(config.scale, UPSCALE_SCALES, "Upscale factor");
    if (media === "video") { add("components", "GetVideoComponents", { video: output }); output = ["components", 0]; }
    if (engine === "model") {
      const model_name = file(config.upscaleModel, catalog.upscaleModels || [], "Upscale model");
      add("upscale_model", "UpscaleModelLoader", { model_name });
      add("upscale", "ImageUpscaleWithModel", { image: output, upscale_model: ["upscale_model", 0] });
    } else if (engine === "rtx") {
      if (!catalog.nodes.includes("RTXVideoSuperResolution")) throw new InputError("NVIDIA RTX VSR needs the NVIDIA RTX nodes in ComfyUI. Install them or choose SeedVR2.");
      const quality = choice(config.rtxQuality ?? POST_DEFAULTS.post.rtxQuality, ["LOW", "MEDIUM", "HIGH", "ULTRA"], "RTX VSR quality");
      add("upscale", "RTXVideoSuperResolution", { images: output, resize_type: "scale by multiplier", "resize_type.scale": scale, quality, ...catalog.rtxDefaults });
    } else {
      number(usedSeed, "SeedVR2 seed", 0, 2 ** 32 - 1, true);
      const batch = media === "image" ? 1 : number(config.videoBatch, "Video batch size", 1, 61, true);
      if ((batch - 1) % 4) throw new InputError("SeedVR2 batch size must be 1, 5, 9, 13…");
      const overlap = media === "video" ? number(config.temporalOverlap, "Temporal overlap", 0, 16, true) : 0;
      if (media === "video" && overlap >= batch) throw new InputError("Temporal overlap must be smaller than the batch size.");
      const tile = number(config.tileSize, "VAE tile size", 64, 4096, true), tileOverlap = number(config.tileOverlap, "VAE tile overlap", 0, 2048, true);
      if (tile % 32 || tileOverlap % 32 || tileOverlap >= tile) throw new InputError("VAE tiles must use a 32-pixel grid, with overlap smaller than the tile.");
      const device = choice(config.device, catalog.devices, "SeedVR2 device");
      const blocks = number(config.blocksToSwap, "Blocks to swap", 0, /3b/i.test(config.ditModel) ? 32 : 36, true);
      add("dit", "SeedVR2LoadDiTModel", { model: file(config.ditModel, catalog.ditModels, "SeedVR2 DiT"), device, blocks_to_swap: blocks, swap_io_components: false, offload_device: "cpu", cache_model: false, attention_mode: "sdpa" });
      add("upscale_vae", "SeedVR2LoadVAEModel", { model: file(config.vaeModel, catalog.upscaleVaes, "SeedVR2 VAE"), device, encode_tiled: true, decode_tiled: true, encode_tile_size: tile, decode_tile_size: tile, encode_tile_overlap: tileOverlap, decode_tile_overlap: tileOverlap, tile_debug: "false", offload_device: "cpu", cache_model: false });
      add("source_size", "GetImageSize", { image: output });
      add("upscale_size", "ComfyMathExpression", { expression: "max(16, 2 * floor(min(a, b) * min(c, 16384 / max(a, b)) / 2 + 0.5))", "values.a": ["source_size", 0], "values.b": ["source_size", 1], "values.c": scale });
      add("upscale", "SeedVR2VideoUpscaler", { image: output, dit: ["dit", 0], vae: ["upscale_vae", 0], seed: usedSeed, resolution: ["upscale_size", 1], max_resolution: 16384, batch_size: batch, uniform_batch_size: media === "video", color_correction: choice(config.colorCorrection, ["lab", "wavelet", "wavelet_adaptive", "hsv", "adain", "none"], "Color correction"), temporal_overlap: overlap, prepend_frames: 0, input_noise_scale: number(config.inputNoise, "Input noise", 0, 1), latent_noise_scale: number(config.latentNoise, "Latent noise", 0, 1), offload_device: "cpu", enable_debug: false });
    }
    output = ["upscale", 0];
    if (engine === "model") {
      // Size from the verified source, independent of the model's native multiplier.
      const [width, height] = modelUpscaleSize(asset.width, asset.height, scale);
      add("upscale_resize", "ImageScale", { image: output, upscale_method: "lanczos", width, height, crop: "disabled" });
      output = joinAlpha(["upscale_resize", 0]);
    }
    if (media === "video") {
      const id = effects.downgrade || videoEffects ? "scaled_video" : "processed";
      add(id, "CreateVideo", { images: output, audio: ["components", 1], fps: ["components", 2], bit_depth: ["components", 3], color_space: ["components", 4] });
      output = [id, 0];
    }
  }
  if (videoEffects) {
    add("video_effects", "ArcshiftVideoEffects", {
      video: output,
      deflicker: effects.deflicker ? number(config.deflickerStrength, "Deflicker strength", 1, 100, true) : 0,
      fps: effects.interpolation ? choice(config.targetFps, [30, 48, 60], "Target frame rate") : 0,
      shutter: effects.motionBlur ? number(config.shutterAngle, "Shutter angle", 1, 360, true) : 0,
      grain: effects.filmGrain ? number(config.grainAmount, "Film grain", 1, 100, true) : 0,
      seed: effects.filmGrain ? usedSeed : 0,
    });
    if (effects.colorSuite) {
      if (!catalog.colorSuite) throw new InputError("Restart ComfyUI through Arcshift to load Color Suite.");
      const { grade } = config;
      for (const { key, label, min, max, step } of GRADE_FIELDS) number(grade?.[key], label, min, max, step === 1);
      if (!grade.mix || gradeName(grade) === "Original") throw new InputError("Choose a color preset or adjust the image before processing.");
      graph.video_effects.inputs.color_grade = JSON.stringify(compileGrade(grade));
    }
    output = ["video_effects", 0];
  }
  if (effects.colors) {
    if (!config.colors || typeof config.colors !== "object") throw new InputError("Color settings are missing.");
    const id = effects.finish || effects.downgrade ? "colors" : "processed";
    add(id, "ArcshiftImageProcessing", { image: output, ...Object.fromEntries(COLOR_FIELDS.map((field) => [field.key, number(config.colors[field.key], field.label, field.min, field.max)])) });
    output = [id, 0];
  }
  if (effects.finish) {
    addFinishNode(add, { finish: config.finish }, output);
    output = ["48", 0];
    if (!usesSharedSeed) usedSeed = graph["48"].inputs.seed;
  }
  if (effects.downgrade) {
    const look = choice(config.look === COMFY_REPOST_LOOK ? REPOST_LOOK : config.look, Object.keys(LOW_PRESETS), "Low quality look");
    const inputs = { [media === "video" ? "video" : "image"]: output, look: look === REPOST_LOOK ? COMFY_REPOST_LOOK : look, seed: usedSeed };
    for (const { key, label } of LOW_FIELDS) if (key !== "motion_smearing" || media === "video") inputs[key] = number(config[key], label, 0, 100);
    add("processed", media === "video" ? "ArcshiftLowQualityVideo" : "ArcshiftLowQualityImage", inputs);
    output = ["processed", 0];
  }
  function finalVideoEffect(id, inputs) {
    if (graph[output[0]].class_type === "ArcshiftVideoEffects") Object.assign(graph[output[0]].inputs, inputs);
    else {
      add(id, "ArcshiftVideoEffects", { video: output, deflicker: 0, fps: 0, shutter: 0, grain: 0, seed: 0, ...inputs });
      output = [id, 0];
    }
  }
  if (effects.watermark) {
    if (watermark?.mediaType !== "image" || !inputAssetReference(watermark.name)) throw new InputError("Choose a watermark image.");
    add("logo_source", "LoadImage", { image: watermark.name });
    add("logo", "JoinImageWithAlpha", { image: ["logo_source", 0], alpha: ["logo_source", 1] });
    const mark = {
      logo: ["logo", 0],
      position: choice(config.watermarkPosition, WATERMARK_POSITIONS, "Watermark position"),
      size: number(config.watermarkSize, "Watermark width", 1, 100, true),
      offset: number(config.watermarkOffset ?? 0, "Watermark offset", 0, 100, true),
    };
    if (media === "image") {
      add("watermark", "ArcshiftImageWatermark", { image: output, ...mark });
      output = ["watermark", 0];
    } else {
      if (!catalog.nodes.includes("ArcshiftImageWatermark")) throw new InputError("Restart ComfyUI to load Watermark.");
      finalVideoEffect("watermark", mark);
    }
  }
  if (effects.transitions) {
    if (!catalog.transitions) throw new InputError("Restart ComfyUI through Arcshift to load Start & end.");
    const inputs = {};
    for (const edge of ["start", "end"]) {
      const mode = choice(config[edge + "Mode"], ["off", "black", "blur", "both"], edge + " transition");
      if (mode === "off") continue;
      inputs[edge + "_seconds"] = number(config[edge + "Seconds"], edge + " duration", 0.1, 30);
      if (mode !== "blur") inputs[edge + "_black"] = number(config[edge + "Black"], edge + " black intensity", 1, 100, true);
      if (mode !== "black") inputs[edge + "_blur"] = number(config[edge + "Blur"], edge + " blur intensity", 1, 100, true);
    }
    if (!Object.keys(inputs).length) throw new InputError("Choose a start or end transition.");
    finalVideoEffect("transitions", inputs);
  }
  if (media === "video") {
    const review = { video: output };
    if (effects.optimize) {
      if (!catalog.optimize) throw new InputError("Restart ComfyUI through Arcshift to load Optimize.");
      const preset = choice(config.optimizePreset, Object.keys(OPTIMIZE_CRF), "Optimization preset");
      review.optimize_crf = OPTIMIZE_CRF[preset];
      review.source_bytes = asset.bytes;
      // Only the last streaming pass can encode the final picture.
      const last = graph[output[0]];
      if (last.class_type === "ArcshiftVideoEffects") last.inputs.optimize_crf = review.optimize_crf;
    }
    add("47", "ArcshiftVideoApproval", review);
    add("69", "SaveVideo", saveVideoInputs(["47", 0], POST_OUTPUT, { reuseStreams: effects.optimize }));
  } else {
    add("47", "ArcshiftImageApproval", { images: output });
    add("69", "ArcshiftSaveImageMinimal", { images: ["47", 0], filename_prefix: POST_OUTPUT });
  }
  const missing = [...new Set(Object.values(graph).map((node) => node.class_type))].filter((type) => !catalog.nodes.includes(type));
  if (missing.length) throw new InputError(`Missing ComfyUI nodes: ${missing.join(", ")}. Restart ComfyUI to load the Post Processing nodes.`);
  return { prompt: graph, seed: usedSeed };
}
