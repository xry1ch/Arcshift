import { readFileSync } from "node:fs";
import { randomInt } from "node:crypto";

const source = JSON.parse(readFileSync(new URL("./workflows/KREA 2.json", import.meta.url), "utf8"));
const node = (id) => source.nodes.find((item) => item.id === id);
const sampler = node(2).widgets_values;
const models = node(19).widgets_values;
const lm = node(36).widgets_values;
const finish = node(48).widgets_values;

export const FINISH_FIELDS = [
  { key: "effect_strength", label: "Strength", min: 0, max: 100, step: 1 },
  { key: "exposure", label: "Exposure", min: -2, max: 2, step: 0.05 },
  { key: "contrast", label: "Contrast", min: -100, max: 100, step: 1 },
  { key: "vibrance", label: "Vibrance", min: -100, max: 100, step: 1 },
  { key: "warmth", label: "Warmth", min: -100, max: 100, step: 1 },
  { key: "sharpness", label: "Sharpness", min: -100, max: 100, step: 1 },
  { key: "film_grain", label: "Film grain", min: 0, max: 100, step: 1 },
  { key: "vignette", label: "Vignette", min: 0, max: 100, step: 1 },
  { key: "color_noise", label: "Color noise", min: 0, max: 100, step: 1 },
  { key: "social_compression", label: "Social compression", min: 0, max: 100, step: 1 },
];

const finishLook = (name, adjustments) => ({ name, finish: Object.fromEntries(FINISH_FIELDS.map(({ key }) => [key, adjustments[key] ?? 0])) });
export const FINISH_PRESETS = [
  finishLook("Soft daylight", { effect_strength: 55, exposure: 0.1, contrast: -12, vibrance: 6, warmth: 3, sharpness: -8, film_grain: 8 }),
  finishLook("Warm snapshot", { effect_strength: 72, exposure: 0.05, contrast: -3, vibrance: 2, warmth: 18, sharpness: 10, film_grain: 16, vignette: 10, social_compression: 10 }),
  finishLook("Low-light phone", { effect_strength: 70, exposure: -0.15, contrast: -6, vibrance: -12, warmth: -5, sharpness: 6, film_grain: 24, vignette: 12, color_noise: 20, social_compression: 24 }),
];

export const DEFAULTS = {
  prompt: "",
  steps: sampler[2], cfg: sampler[3], sampler: sampler[4], scheduler: sampler[5], denoise: sampler[6],
  seed: sampler[0], randomSeed: sampler[1] === "randomize",
  model: models[0], textEncoder: models[1], vae: models[2], width: models[3], height: models[4],
  negative: "",
  loras: [],
  lmEnabled: node(36).mode === 0,
  lm: {
    model: lm[0], draftModel: lm[1], systemPrompt: "", preset: "custom", reasoningTag: lm[3], triggerWord: "",
    seed: lm[4], randomSeed: lm[5] === "randomize", host: lm[6], port: lm[7],
    temperature: lm[8], maxTokens: lm[9], unloadLlm: lm[10], unloadComfyModels: lm[11],
  },
  finishEnabled: node(48).mode === 0,
  finish: {
    ...Object.fromEntries(FINISH_FIELDS.map((field, index) => [field.key, finish[index]])),
    seed: finish[10], randomSeed: finish[11] === "randomize",
  },
};

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function number(value, label, min, max, integer = false) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) {
    throw new InputError(`${label}: enter ${integer ? "an integer" : "a number"} between ${min} and ${max}.`);
  }
  return value;
}

export function text(value, label, max = 100_000) {
  if (typeof value !== "string" || value.length > max) throw new InputError(`${label}: invalid text.`);
  return value;
}

const normalized = (value) => value.replaceAll("\\", "/").toLowerCase();
export function file(value, options, label) {
  text(value, label, 1000);
  if (/[:\0]/.test(value) || value.startsWith("/") || value.startsWith("\\") || value.split(/[\\/]/).includes("..")) {
    throw new InputError(`${label}: select a ComfyUI file.`);
  }
  const selected = options.find((option) => normalized(option) === normalized(value));
  if (!selected) throw new InputError(`${label}: “${value}” is not available in ComfyUI. Refresh the model list.`);
  return selected;
}

export function choice(value, options, label) {
  if (!options.includes(value)) throw new InputError(`${label}: select an available option.`);
  return value;
}

export function boolean(value, label) {
  if (typeof value !== "boolean") throw new InputError(`${label}: invalid value.`);
  return value;
}

export function seed(value, randomize, label) {
  boolean(randomize, label);
  return randomize ? randomInt(0, 2 ** 48 - 1) : number(value, label, 0, Number.MAX_SAFE_INTEGER, true);
}

export function loraStack(settings, catalog) {
  if (!Array.isArray(settings.loras) || settings.loras.length > 64) throw new InputError("The list supports up to 64 LoRAs.");
  const stack = { model: ["19:1", 0], clip: ["19:13", 0] };
  settings.loras.forEach((lora, index) => {
    if (!lora || typeof lora !== "object") throw new InputError("Invalid LoRA.");
    const enabled = boolean(lora.enabled, "LoRA");
    stack[`lora_${index + 1}`] = {
      on: enabled,
      lora: enabled ? file(lora.name, catalog.loras, "LoRA") : text(lora.name, "LoRA", 1000),
      strength: number(lora.strength, "LoRA strength", -100, 100),
      strengthTwo: lora.strengthClip == null ? null : number(lora.strengthClip, "CLIP strength", -100, 100),
    };
  });
  return stack;
}

export function addLmNode(add, settings, prompt) {
  const config = settings.lm;
  if (!config || typeof config !== "object") throw new InputError("LM Studio settings are missing.");
  let enhanced = prompt;
  if (!boolean(settings.reuseEnhancedPrompt ?? false, "Reuse enhanced prompt")) {
    add("36", "> LMStudio", {
      prompt, model_identifier: text(config.model, "LM Studio model", 1000),
      system_message: text(config.systemPrompt, "System prompt"),
      temperature: number(config.temperature, "Temperature", 0.01, 1), ...lmNodeOptions(config),
    }, "Enhance prompt");
    enhanced = ["36", 0];
  }
  const trigger = text(config.triggerWord ?? "", "Trigger word", 256).trim();
  if (!trigger) return enhanced;
  add("lm_trigger", "ArcshiftPromptTrigger", { prompt: enhanced, trigger }, "Keep LoRA trigger");
  return ["lm_trigger", 0];
}

export function lmNodeOptions(config) {
  return {
    draft_model: text(config.draftModel, "Draft model", 1000),
    reasoning_tag: text(config.reasoningTag, "Reasoning tag", 100),
    seed: seed(config.seed, config.randomSeed, "LM Studio seed"),
    ip: choice(config.host, ["localhost", "127.0.0.1", "[::1]"], "LM Studio host"),
    port: number(config.port, "LM Studio port", 1, 65535, true),
    max_tokens: number(config.maxTokens, "Max tokens", -1, Number.MAX_SAFE_INTEGER, true),
    unload_llm: boolean(config.unloadLlm, "Unload LLM"), unload_comfy_models: boolean(config.unloadComfyModels, "Unload ComfyUI models"),
  };
}

export function addFinishNode(add, settings, image) {
  const config = settings.finish;
  if (!config || typeof config !== "object") throw new InputError("Photo Finish settings are missing.");
  const inputs = { image };
  for (const field of FINISH_FIELDS) inputs[field.key] = number(config[field.key], field.label, field.min, field.max);
  inputs.seed = seed(config.seed, config.randomSeed, "Finish seed");
  add("48", "ArcshiftPhotoFinish", inputs, "Photo Finish");
}

export function buildPrompt(settings, catalog, { allowEmptyPrompt = false } = {}) {
  if (!settings || typeof settings !== "object") throw new InputError("Generation settings are missing.");
  const prompt = text(settings.prompt, "Prompt");
  if (!allowEmptyPrompt && !prompt.trim()) throw new InputError("Enter a prompt.");
  const usedSeed = seed(settings.seed, settings.randomSeed, "Seed");
  const width = number(settings.width, "Width", 16, 16384, true);
  const height = number(settings.height, "Height", 16, 16384, true);
  if (width % 8 || height % 8) throw new InputError("Width and height must be multiples of 8.");
  const lmEnabled = boolean(settings.lmEnabled, "LM Studio");
  const finishEnabled = boolean(settings.finishEnabled, "Photo Finish");
  const graph = {};
  const add = (id, class_type, inputs, title = class_type) => { graph[id] = { class_type, inputs, _meta: { title } }; };

  add("19:1", "UNETLoader", { unet_name: file(settings.model, catalog.models, "Base model"), weight_dtype: "default" });
  add("19:13", "CLIPLoader", { clip_name: file(settings.textEncoder, catalog.textEncoders, "Text encoder"), type: "krea2", device: "default" });
  add("19:4", "VAELoader", { vae_name: file(settings.vae, catalog.vaes, "VAE") });
  add("19:10", "EmptyLatentImage", { width, height, batch_size: 1 });

  add("55", "Power Lora Loader (rgthree)", loraStack(settings, catalog), "LoRAs");

  const positive = lmEnabled ? addLmNode(add, settings, prompt) : prompt;
  add("6", "CLIPTextEncode", { clip: ["55", 1], text: positive }, "Positive Prompt");
  add("17", "CLIPTextEncode", { clip: ["55", 1], text: text(settings.negative, "Negative prompt") }, "Negative Prompt");
  const rebalance = node(16).widgets_values;
  add("16", "ConditioningKrea2Rebalance", {
    conditioning: ["6", 0], preset: rebalance[0], per_layer_weights: rebalance[1], multiplier: rebalance[2], renormalize: rebalance[3],
  });
  add("2", "KSampler", {
    model: ["55", 0], positive: ["16", 0], negative: ["17", 0], latent_image: ["19:10", 0], seed: usedSeed,
    steps: number(settings.steps, "Steps", 1, 10000, true), cfg: number(settings.cfg, "CFG", 0, 100),
    sampler_name: choice(settings.sampler, catalog.samplers, "Sampler"), scheduler: choice(settings.scheduler, catalog.schedulers, "Scheduler"),
    denoise: number(settings.denoise, "Denoise", 0, 1),
  });
  add("3", "VAEDecode", { samples: ["2", 0], vae: ["19:4", 0] });
  if (finishEnabled) addFinishNode(add, settings, ["3", 0]);
  add("47", "ArcshiftImageApproval", { images: [finishEnabled ? "48" : "3", 0] }, "Review image");
  add("69", "ArcshiftSaveImageMinimal", { images: ["47", 0], filename_prefix: node(69).widgets_values[0] }, "Save approved image");

  const missing = [...new Set(Object.values(graph).map((item) => item.class_type))].filter((type) => !catalog.nodes.includes(type));
  if (missing.length) throw new InputError(`Missing ComfyUI nodes: ${missing.join(", ")}. Restart ComfyUI after installing them.`);
  return { prompt: graph, seed: usedSeed };
}
