import { readFileSync } from "node:fs";
import { DEFAULTS, InputError, number, choice, file, seed, text, boolean, lmNodeOptions } from "./workflow.mjs";
import { videoDimensions, videoFrames, MAX_VIDEO_SECONDS } from "./public/video-size.js";
import { saveVideoInputs } from "./video-output.mjs";
import { REFMOD_DEFAULTS, applyVisualRefmod } from "./refmod-library.mjs";
import { inputAssetReference } from "./images.mjs";

const workflow = JSON.parse(readFileSync(new URL("./workflows/MiniMax H3.json", import.meta.url), "utf8"));
export const VIDEO_ENHANCE_NODE = "ArcshiftVideoEnhance";
export const VIDEO_ENHANCE_INSTRUCTIONS = {
  i2va: "Write one concise MiniMax H3 image-to-video prompt in English. If a first frame is supplied, begin there and preserve its visible subjects, appearance, setting and framing unless the direction calls for a change. Describe subject and camera movement in temporal order. Include sound or dialogue where appropriate and preserve quoted dialogue verbatim in its original language. If no direction is supplied, propose natural motion that fits the image. Return only the video prompt.",
  t2va: "Write one concise MiniMax H3 text-to-video prompt in English based on the supplied direction. Establish the subjects, setting and framing, then describe the action and camera movement in temporal order. Keep the user's requested details. Include sound or dialogue where appropriate and preserve quoted dialogue verbatim in its original language. Return only the video prompt.",
};
export const VIDEO_DEFAULTS = {
  prompt: "", ...workflow.defaults, ...REFMOD_DEFAULTS, animationDraftId: "", loras: [],
  enhanceEnabled: false, enhanceUseFirstFrame: true, enhanceTextEnabled: false, enhanceModel: "", enhancePreset: "", enhanceTemperature: 0.7,
  lm: { host: "127.0.0.1", port: 1234, maxTokens: 768, draftModel: "", reasoningTag: DEFAULTS.lm.reasoningTag,
    seed: DEFAULTS.lm.seed, randomSeed: true, unloadLlm: true, unloadComfyModels: true },
};
export const VIDEO_CLASSES = ["UNETLoader", "CLIPLoader", "VAELoader", "LoraLoader", "LTX_lora_loader", "H3AdaLNLoRAFix", "H3SLAAttention", "MiniMaxLowVRAMAttention", "MiniMaxChunkFeedForward", "H3MiniMaxCache", "MiniMaxH3ImageToVideo", "BasicGuider", "BasicScheduler", "KSamplerSelect", "RandomNoise", "SamplerCustomAdvanced", "VAEDecode", "VAEDecodeAudio", "WebcamCapture", "ImageScale", "CreateVideo", "ArcshiftVideoApproval", "SaveVideo"];
export const VIDEO_CONTINUATION_CLASSES = ["ArcshiftH3LoadAVState", "ArcshiftH3ContinueAV", "ArcshiftH3TrimContinuation", "ArcshiftH3SaveAVState"];
const CONTEXT_FRAMES = 39;
const STATE_PREFIX = "arcshift-h3";
const LEGACY_STATE_PREFIX = "workflow-studio-h3";

export function continuationSource(record) {
  const graph = record?.prompt?.[2];
  const savedVideo = record?.outputs?.["69"]?.images?.some((item) => item?.type === "output" && /\.mp4$/i.test(item.filename));
  const approval = graph?.["47"]?.class_type;
  if (record?.status?.status_str !== "success" || !savedVideo ||
    !["ArcshiftVideoApproval", "FramefieldVideoApproval", "LMStudioVideoApproval"].includes(approval)
    || ![STATE_PREFIX, LEGACY_STATE_PREFIX].includes(graph?.h3_save_state?.inputs?.filename_prefix)) return null;
  const message = record.outputs.h3_save_state?.text?.[0];
  const checkpoint = typeof message === "string" && message.match(/^Saved H3 candidate: ((?:arcshift|workflow-studio)-h3_\d{8}_\d{6}_[a-f0-9]{32}\.safetensors)$/)?.[1];
  if (!checkpoint) return null;
  try {
    const profile = JSON.parse(graph.h3_continue.inputs.model_id);
    return typeof profile?.model === "string" ? { checkpoint, profile } : null;
  } catch { return null; }
}

export function buildVideoPrompt(settings, catalog, asset = null, enhanceReference = null, checkpoint = "") {
  const mode = choice(settings.mode, ["i2va", "t2va"], "Video mode");
  choice(settings.scaleMode, ["mp", "dimensions"], "Scale mode");
  const prompt = text(settings.prompt, "Prompt");
  const enhance = (mode === "t2va" ? settings.enhanceTextEnabled : settings.enhanceEnabled) === true;
  const enhanceWithFirstFrame = enhance && mode === "i2va" && boolean(settings.enhanceUseFirstFrame ?? true, "Send input image to LM Studio");
  if (!enhanceWithFirstFrame && !prompt.trim()) throw new InputError("Describe the video you want to generate.");
  if (mode === "i2va" && !inputAssetReference(asset?.name)) throw new InputError("Attach a first-frame image for I2VA.");
  if (settings.scaleMode === "mp") {
    number(settings.megapixels, "Megapixels", 0.1, 16);
    if (mode === "t2va") { number(settings.width, "Canvas width", 32, 4096, true); number(settings.height, "Canvas height", 32, 4096, true); }
  }
  const dimensions = videoDimensions(settings, mode === "i2va" ? asset : null);
  if (!dimensions) throw new InputError("Choose a valid video size.");
  const { width, height } = dimensions;
  number(width, "Video width", 32, 4096, true); number(height, "Video height", 32, 4096, true);
  if (width % 32 || height % 32 || width * height > 16_000_000) throw new InputError("H3 dimensions must use a 32-pixel grid, up to 16 MP.");
  const maxDuration = checkpoint ? Math.floor((videoFrames(MAX_VIDEO_SECONDS) - CONTEXT_FRAMES) / 24) : MAX_VIDEO_SECONDS;
  const duration = number(settings.duration, checkpoint ? "Extension length" : "Video length", 1, maxDuration, true);
  const length = videoFrames(duration + (checkpoint ? CONTEXT_FRAMES / 24 : 0));
  const usedSeed = seed(settings.seed, settings.randomSeed, "Noise seed"), graph = {};
  const add = (id, class_type, inputs) => { graph[id] = { class_type, inputs }; };
  const loadTemporaryImage = (id, name) => add(id, "WebcamCapture", { image: `${name} [temp]`, width: 0, height: 0, capture_on_queue: false });
  add("h3_model", "UNETLoader", { unet_name: file(settings.model, catalog.models, "H3 model"), weight_dtype: "default" });
  add("h3_clip", "CLIPLoader", { clip_name: file(settings.textEncoder, catalog.textEncoders, "H3 text encoder"), type: "minimax", device: "default" });
  add("h3_vae", "VAELoader", { vae_name: file(settings.vae, catalog.vaes, "H3 video VAE") });
  add("h3_audio_vae", "VAELoader", { vae_name: file(settings.audioVae, catalog.audioVaes, "H3 audio VAE") });
  let model = ["h3_model", 0];
  const sparsity = number(settings.sparseRatio, "Sparse ratio", 0, 0.95);
  if (sparsity > 0) { add("h3_sparse", "H3SLAAttention", { model, ...workflow.patches.sparse, sparsity_ratio: sparsity }); model = ["h3_sparse", 0]; }
  if (boolean(settings.lowVram, "Low VRAM")) {
    add("h3_low_attention", "MiniMaxLowVRAMAttention", { model, ...workflow.patches.lowAttention });
    add("h3_low_ff", "MiniMaxChunkFeedForward", { model: ["h3_low_attention", 0], ...workflow.patches.lowFeedForward }); model = ["h3_low_ff", 0];
  }
  if (boolean(settings.h3Cache, "H3 cache")) { add("h3_cache", "H3MiniMaxCache", { model, ...workflow.patches.cache }); model = ["h3_cache", 0]; }
  if (!Array.isArray(settings.loras) || settings.loras.length > 64) throw new InputError("The list supports up to 64 LoRAs.");
  const loras = settings.loras.map((lora) => {
    if (!lora || typeof lora !== "object") throw new InputError("Invalid LoRA.");
    const enabled = boolean(lora.enabled, "LoRA");
    return { on: enabled, lora: enabled ? file(lora.name, catalog.loras, "H3 LoRA") : text(lora.name, "LoRA", 1000), str: number(lora.strength, "LoRA strength", -100, 100), v: 1, a: 1, t: 1 };
  });
  if (loras.some((lora) => lora.on)) {
    add("h3_loras", "LTX_lora_loader", { model, mode: workflow.patches.loraMode, stack_data: JSON.stringify(loras) }); model = ["h3_loras", 0];
  }
  add("h3_lora_fix", "H3AdaLNLoRAFix", { model, mode: workflow.patches.loraFix }); model = ["h3_lora_fix", 0];
  const conditioning = { clip: ["h3_clip", 0], vae: ["h3_vae", 0], prompt, width, height, length };
  if (mode === "i2va") {
    // WebcamCapture loads an existing still without enumerating ComfyUI's input folder.
    if (asset.type === "temp") loadTemporaryImage("source", asset.name);
    else add("source", "LoadImage", { image: asset.name });
    add("h3_first_frame", "ImageScale", { image: ["source", 0], width, height, upscale_method: "lanczos", crop: "center" });
    conditioning.first_frame = ["h3_first_frame", 0];
  }
  if (enhance) {
    const model = choice(settings.enhanceModel, catalog.videoVisionModels || [], "Enhance vision model");
    const system_prompt = text(settings.enhanceSystemPrompt ?? VIDEO_ENHANCE_INSTRUCTIONS[mode], "Enhance system prompt");
    if (!system_prompt.trim()) throw new InputError("Select an Enhance system prompt.");
    const inputs = { model, prompt, system_prompt };
    if (catalog.videoEnhanceTemperature) inputs.temperature = number(settings.enhanceTemperature ?? VIDEO_DEFAULTS.enhanceTemperature, "Enhance temperature", 0, 1);
    if (catalog.videoEnhanceConnection) Object.assign(inputs, lmNodeOptions({ ...VIDEO_DEFAULTS.lm, ...settings.lm }));
    if (enhanceWithFirstFrame) inputs.image = conditioning.first_frame;
    if (mode === "t2va" && enhanceReference) {
      loadTemporaryImage("h3_enhance_reference", enhanceReference.name);
      inputs.reference_image = ["h3_enhance_reference", 0];
    }
    add("h3_enhance", VIDEO_ENHANCE_NODE, inputs);
    conditioning.prompt = ["h3_enhance", 0];
  }
  add("h3_conditioning", "MiniMaxH3ImageToVideo", conditioning);
  let positive = applyVisualRefmod(graph, settings, catalog, ["h3_conditioning", 0], "h3");
  const target = ["h3_conditioning", 1];
  const canCapture = length >= CONTEXT_FRAMES && VIDEO_CONTINUATION_CLASSES.every((name) => catalog.nodes.includes(name));
  if (checkpoint && !canCapture) throw new InputError("Continuing this clip requires the H3 continuation nodes.");
  const steps = number(settings.steps, "Steps", 1, 10000, true);
  const scheduler = choice(settings.scheduler, catalog.schedulers, "Scheduler");
  const sampler = choice(settings.sampler, catalog.samplers, "Sampler");
  if (canCapture) {
    const refmod = graph.h3_refmod?.inputs;
    const profile = {
      width, height, scaleMode: "dimensions", model: graph.h3_model.inputs.unet_name, textEncoder: graph.h3_clip.inputs.clip_name,
      vae: graph.h3_vae.inputs.vae_name, audioVae: graph.h3_audio_vae.inputs.vae_name, steps, sampler, scheduler,
      sparseRatio: sparsity, lowVram: settings.lowVram, h3Cache: settings.h3Cache,
      loras: loras.filter((lora) => lora.on).map((lora) => ({ name: lora.lora, enabled: true, strength: lora.str })),
      ...(refmod && { refmod: refmod.mod_1, refmodStrength: refmod.strength_1 }),
    };
    const context = { positive, target_latent: target, context_frames: CONTEXT_FRAMES, model_id: JSON.stringify(profile) };
    if (checkpoint) {
      add("h3_load_state", "ArcshiftH3LoadAVState", { state_filename: checkpoint });
      context.previous_latent = ["h3_load_state", 0];
    }
    add("h3_continue", "ArcshiftH3ContinueAV", context);
    positive = ["h3_continue", 0];
  }
  add("h3_guider", "BasicGuider", { model, conditioning: positive });
  add("h3_scheduler", "BasicScheduler", { model, scheduler, steps, denoise: 1 });
  add("h3_sampler", "KSamplerSelect", { sampler_name: sampler });
  add("h3_noise", "RandomNoise", { noise_seed: usedSeed });
  add("h3_sample", "SamplerCustomAdvanced", { noise: ["h3_noise", 0], guider: ["h3_guider", 0], sampler: ["h3_sampler", 0], sigmas: ["h3_scheduler", 0], latent_image: target });
  const sampled = ["h3_sample", 1];
  add("h3_decode", "VAEDecode", { samples: sampled, vae: ["h3_vae", 0] });
  add("h3_audio", "VAEDecodeAudio", { samples: sampled, vae: ["h3_audio_vae", 0] });
  let images = ["h3_decode", 0], audio = ["h3_audio", 0];
  if (canCapture) {
    add("h3_trim", "ArcshiftH3TrimContinuation", { images, audio, timing: ["h3_continue", 1] });
    images = ["h3_trim", 0]; audio = ["h3_trim", 1];
  }
  add("processed", "CreateVideo", { images, audio, fps: 24, bit_depth: 8, color_space: "sRGB" });
  add("47", "ArcshiftVideoApproval", { video: ["processed", 0] });
  add("69", "SaveVideo", saveVideoInputs(["47", 0], "VideoGeneration"));
  if (canCapture) add("h3_save_state", "ArcshiftH3SaveAVState", { latent: sampled, timing: ["h3_continue", 1], filename_prefix: STATE_PREFIX });
  const missing = [...new Set(Object.values(graph).map((node) => node.class_type))].filter((name) => !catalog.nodes.includes(name));
  if (missing.length) throw new InputError(`Missing ComfyUI nodes: ${missing.join(", ")}.`);
  return { prompt: graph, seed: usedSeed };
}
