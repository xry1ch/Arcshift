import { EDIT_DEFAULTS, validateImageAsset } from "./klein.mjs";
import { compositeQwenEditMask } from "./qwen-edit-mask.mjs";
import { InputError, addFinishNode, addLmNode, boolean, choice, file, loraStack, number, seed, text } from "./workflow.mjs";

export const MAX_QWEN_EDIT_REFERENCES = 9;
export const QWEN_EDIT_PRESETS = [
  { id: "original", name: "Default", text: "Rewrite the user's image-edit instruction clearly in English. Describe the requested change to <image1> and keep other details unchanged. Return only the edit instruction." },
  { id: "precise", name: "Precise", text: "Describe the changes requested for <image1> in precise English. Preserve the subject's identity, pose, framing, lighting and background unless the user asks to change them. Return only the instruction." },
  { id: "reference", name: "Reference", text: "Write a concise English instruction for editing <image1>. Specify what to transfer from each requested reference image, such as clothing, color, material or style. Return only the instruction." },
];
export const QWEN_EDIT_DEFAULTS = {
  prompt: "", negative: "", processingMP: 1,
  model: "qwen_image_2.1_int8_convrot.safetensors",
  textEncoder: "qwen3vl_8b_int8_convrot.safetensors",
  vae: "qwen_image_2.1_vae_bf16.safetensors",
  steps: 25, cfg: 1, sampler: "euler", scheduler: "simple", seed: 0, randomSeed: true,
  cacheDevice: "auto", cacheDtype: "default",
  loras: [], lmEnabled: false, finishEnabled: false,
  maskEnabled: EDIT_DEFAULTS.maskEnabled, maskAuto: EDIT_DEFAULTS.maskAuto,
  maskMargin: EDIT_DEFAULTS.maskMargin, maskFeather: EDIT_DEFAULTS.maskFeather,
  maskModel: EDIT_DEFAULTS.maskModel, maskTarget: EDIT_DEFAULTS.maskTarget,
  lm: { ...EDIT_DEFAULTS.lm, systemPrompt: QWEN_EDIT_PRESETS[0].text },
  finish: structuredClone(EDIT_DEFAULTS.finish),
};
export const QWEN_EDIT_CLASSES = [
  "LoadImage", "UNETLoader", "CLIPLoader", "VAELoader", "TextEncodeQwenImage21", "QwenImage21Cache",
  "KSampler", "VAEDecode", "ArcshiftImageApproval", "ArcshiftSaveImageMinimal",
];
export const QWEN_EDIT_OPTIONAL_CLASSES = ["LoraLoader", "> LMStudio", "ArcshiftPhotoFinish"];

export function buildQwenImageEditPrompt(settings, catalog, images) {
  const prompt = text(settings?.prompt, "Prompt").trim();
  if (!prompt) throw new InputError("Enter an edit instruction.");
  const source = validateImageAsset(images?.source, "Source image", 1);
  const references = images.references ?? [];
  if (!Array.isArray(references) || references.length > MAX_QWEN_EDIT_REFERENCES) {
    throw new InputError(`Choose up to ${MAX_QWEN_EDIT_REFERENCES} reference images.`);
  }
  const installed = (key, options, label) => {
    const name = QWEN_EDIT_DEFAULTS[key];
    if (settings[key] !== undefined && settings[key] !== name) return file(settings[key], options, label);
    const selected = options.find((option) => option.toLowerCase() === name)
      ?? options.find((option) => option.split(/[\\/]/).at(-1).toLowerCase() === name);
    return file(selected ?? options[0] ?? name, options, label);
  };
  const megapixels = number(settings.processingMP, "Processing size", 0, 4);
  const resolution = Math.round(Math.sqrt(megapixels) * 32) * 32;
  const usedSeed = seed(settings.seed, settings.randomSeed, "Seed");
  const graph = {};
  const add = (id, class_type, inputs) => { graph[id] = { class_type, inputs }; return [id, 0]; };
  const sourceImage = add("source", "LoadImage", { image: source.name });
  const imageInputs = { "images.image_1": sourceImage };
  for (const [index, reference] of references.entries()) {
    const slot = index + 2;
    const asset = validateImageAsset(reference, `Reference image ${slot}`, 1);
    imageInputs[`images.image_${slot}`] = add(`reference_${slot}`, "LoadImage", { image: asset.name });
  }
  let unet = add("19:1", "UNETLoader", { unet_name: installed("model", catalog.models, "Base model"), weight_dtype: "default" });
  let clip = add("19:13", "CLIPLoader", { clip_name: installed("textEncoder", catalog.textEncoders, "Text encoder"), type: "qwen_image", device: "default" });
  const vae = add("19:4", "VAELoader", { vae_name: installed("vae", catalog.vaes, "VAE") });
  const loras = settings.loras ?? [];
  const stack = loraStack({ loras }, catalog);
  for (const index of loras.keys()) {
    const id = `lora_${index + 1}`;
    const lora = stack[id];
    if (!lora.on) continue;
    unet = add(id, "LoraLoader", {
      model: unet, clip, lora_name: lora.lora, strength_model: lora.strength, strength_clip: lora.strengthTwo ?? lora.strength,
    });
    clip = [id, 1];
  }
  let instruction = prompt;
  if (boolean(settings.lmEnabled ?? false, "LM Studio")) {
    const systemPrompt = text(settings.lm?.systemPrompt, "System prompt");
    const imageTags = "Preserve all literal image tags exactly. The source is <image1> and reference images start at <image2>.";
    addLmNode(add, { ...settings, lm: { ...settings.lm, systemPrompt: `${systemPrompt}\n\n${imageTags}` } }, prompt);
    instruction = ["36", 0];
  }
  const model = add("qwen_cache", "QwenImage21Cache", {
    model: unet,
    device: choice(settings.cacheDevice ?? QWEN_EDIT_DEFAULTS.cacheDevice, ["auto", "gpu", "cpu", "off"], "Cache device"),
    dtype: choice(settings.cacheDtype ?? QWEN_EDIT_DEFAULTS.cacheDtype, ["default", "int8", "int4"], "Cache precision"),
  });
  const positive = add("qwen_conditioning", "TextEncodeQwenImage21", {
    clip, vae, prompt: instruction, negative_prompt: text(settings.negative ?? "", "Negative prompt"), resolution, ...imageInputs,
  });
  const samples = add("2", "KSampler", {
    model, positive, negative: ["qwen_conditioning", 1], latent_image: ["qwen_conditioning", 2], seed: usedSeed,
    steps: number(settings.steps, "Steps", 1, 10000, true), cfg: number(settings.cfg, "CFG", 0, 100),
    sampler_name: choice(settings.sampler, catalog.samplers, "Sampler"),
    scheduler: choice(settings.scheduler, catalog.schedulers, "Scheduler"), denoise: 1,
  });
  let decoded = add("3", "VAEDecode", { samples, vae });
  if (boolean(settings.finishEnabled ?? false, "Photo Finish")) {
    addFinishNode(add, settings, decoded);
    decoded = ["48", 0];
  }
  if (boolean(settings.maskEnabled ?? false, "Mask")) decoded = compositeQwenEditMask(add, catalog, images.mask, source, sourceImage, decoded);
  const approved = add("47", "ArcshiftImageApproval", { images: decoded });
  add("69", "ArcshiftSaveImageMinimal", { images: approved, filename_prefix: "ComfyUI" });
  const missing = [...new Set(Object.values(graph).map((node) => node.class_type))].filter((type) => !catalog.nodes.includes(type));
  if (missing.length) throw new InputError(`Qwen Image 2.1 needs these ComfyUI nodes: ${missing.join(", ")}.`);
  return { prompt: graph, seed: usedSeed };
}
