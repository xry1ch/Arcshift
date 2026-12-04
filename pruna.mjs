import { randomUUID } from "node:crypto";
import { InputError, boolean, choice, file, loraStack, number, seed, text } from "./workflow.mjs";
import { REFMOD_DEFAULTS, applyVisualRefmod, loadVisualRefmod } from "./refmod-library.mjs";
import { inputAssetReference } from "./images.mjs";

export const PRUNA_DEFAULTS = {
  mode: "t2i", prompt: "", ratio: "1:1", prunaMP: "4", seed: 0, randomSeed: true, loras: [],
  sampler: "euler",
  emptyImageReference: false,
  model: "minimax_h3_image_pruned_w4a8.safetensors",
  textEncoder: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
  vae: "minimax_h3_image_vae_fp16.safetensors",
  upsampler: "p-h3-image_prompt_upsampler_w4a8.safetensors", upsamplePrompt: false,
  ...REFMOD_DEFAULTS,
};
export const PRUNA_CLASSES = ["MiniMaxH3ImageConditioning", "UNETLoader", "LoraLoaderModelOnly", "CLIPLoader", "VAELoader", "BasicGuider", "KSamplerSelect", "BasicScheduler", "RandomNoise", "SamplerCustomAdvanced", "VAEDecode", "ArcshiftImageApproval", "SaveImage", "TextGenerateV2", "ImageScale", "EmptyImage", "MiniMaxH3RefModInspect", "ImageFromBatch", "StringConcatenate"];
export const PRUNA_MEGAPIXELS = ["2", "4", "8", "16"];
const REFMOD_NAME = "[\\p{L}\\p{N}][\\p{L}\\p{N} _-]{0,63}";

export function refmodDraft(settings) {
  const name = text(settings.name, "RefMod name", 64).trim();
  if (!new RegExp(`^${REFMOD_NAME}$`, "u").test(name) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(name)) {
    throw new InputError("Use a name of 1 to 64 letters, numbers, spaces, hyphens or underscores.");
  }
  const images = settings.images;
  if (!Array.isArray(images) || images.length < 1 || images.length > 16 || images.some((image) => inputAssetReference(image)?.subfolder !== "")) {
    throw new InputError("Add between one and 16 photos.");
  }
  return { name, images };
}

export function buildRefmodPrompt({ name }, assets, vae) {
  const graph = { refmod_vae: { class_type: "VAELoader", inputs: { vae_name: vae } } };
  const inputs = {
    name, vae: ["refmod_vae", 0], mode: "encode", concept_type: "generic", description: "", save: false,
    ref_resolution: 1024, pool_h: 16, pool_w: 16, latent_frames: 16, identity: 0, merge: false, motion_only: false,
    multiplier: 1, max_tokens: 16384, background_retention: 0, budget_policy: "error",
  };
  assets.forEach(({ name: image }, index) => {
    const id = `refmod_photo_${index + 1}`;
    graph[id] = { class_type: "LoadImage", inputs: { image } };
    inputs[`refs_image.ref_image_${index}`] = [id, 0];
  });
  graph.refmod_extract = { class_type: "MiniMaxH3RefModExtract", inputs };
  graph.refmod_save = { class_type: "MiniMaxH3RefModSave", inputs: { mods: ["refmod_extract", 0], filename_prefix: "", subfolder: `studio/${randomUUID()}` } };
  return { prompt: graph };
}

export function savedRefmod(path) {
  if (typeof path !== "string") return null;
  return path.replaceAll("\\", "/").match(new RegExp(`(?:^|/)(studio/[a-f0-9-]{36}/${REFMOD_NAME})\\.safetensors$`, "u"))?.[1] || null;
}

const RATIOS = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9", "9:21"];

function dimensions(ratio, megapixels) {
  const side = (aspect) => Math.max(32, Math.round(32 * Math.sqrt(megapixels * aspect)) * 32);
  return { width: side(ratio), height: side(1 / ratio) };
}

export function prunaImages(settings) {
  if (choice(settings.mode, ["t2i", "edit"], "MiniMax H3 Image mode") === "t2i") return [];
  if (!settings.source) throw new InputError("Attach an image to edit.");
  if (!Array.isArray(settings.references) || settings.references.length > 15) throw new InputError("Choose up to 15 reference images.");
  const names = [settings.source, ...settings.references];
  if (names.some((name) => !inputAssetReference(name))) throw new InputError("Upload the edit images first.");
  return names;
}

export function buildPrunaPrompt(settings, catalog, images, { promptImageSize = 1024, promptTokenLimit = 1536 } = {}) {
  const names = prunaImages(settings);
  if (names.some((name, i) => images[i]?.name !== name)) throw new InputError("Upload the edit images first.");
  const request = text(settings.prompt, "Prompt").trim();
  if (!request) throw new InputError("Describe the image you want to generate or edit.");
  const megapixels = Number(choice(settings.prunaMP, PRUNA_MEGAPIXELS, "Megapixels"));
  const source = names.length ? images[0] : null;
  const [w, h] = source ? [source.width, source.height] : choice(settings.ratio, RATIOS, "Aspect ratio").split(":").map(Number);
  const { width, height } = dimensions(w / h, megapixels);
  number(width, "Image width", 32, 16384, true);
  number(height, "Image height", 32, 16384, true);
  const usedSeed = seed(settings.seed, settings.randomSeed, "Seed");
  const graph = {};
  const add = (id, class_type, inputs) => { graph[id] = { class_type, inputs }; return [id, 0]; };
  const loadClip = (id, name, options, label) => add(id, "CLIPLoader", { clip_name: file(name, options, label), type: "minimax", device: "default" });
  let model = add("pruna_model", "UNETLoader", { unet_name: file(settings.model, catalog.models, "MiniMax H3 Image checkpoint"), weight_dtype: "default" });
  const { model: _model, clip: _clip, ...loras } = loraStack(settings, catalog);
  for (const [id, lora] of Object.entries(loras)) {
    if (lora.on) model = add(`pruna_${id}`, "LoraLoaderModelOnly", { model, lora_name: lora.lora, strength_model: lora.strength });
  }
  const clip = loadClip("pruna_clip", settings.textEncoder, catalog.textEncoders, "MiniMax H3 text encoder");
  const vae = add("pruna_vae", "VAELoader", { vae_name: file(settings.vae, catalog.vaes, "MiniMax H3 Image VAE") });
  const conditioning = { clip, vae, prompt: request, width, height };
  const visualRefmod = settings.mode === "t2i" ? loadVisualRefmod(graph, settings, catalog, "pruna") : null;
  if (visualRefmod) {
    if (!catalog.refmodVae) throw new InputError("Using a RefMod as a picture reference requires the MiniMax H3 video VAE.");
    const refmodVae = add("pruna_refmod_vae", "VAELoader", { vae_name: catalog.refmodVae });
    const weakened = settings.refmodStrength < 1;
    add("pruna_refmod_image", "MiniMaxH3RefModInspect", {
      mods: visualRefmod, index: 0, preview: weakened ? "compare_strength" : "stored",
      strength: settings.refmodStrength, visual_preview: "first_frame", vae: refmodVae,
    });
    const decodedRefmod = ["pruna_refmod_image", 1];
    conditioning["images.image_1"] = weakened
      ? add("pruna_refmod_frame", "ImageFromBatch", { image: decodedRefmod, batch_index: -1, length: 1 })
      : decodedRefmod;
  } else if (settings.mode === "t2i" && boolean(settings.emptyImageReference ?? false, "Empty image reference")) {
    // Omitting the VAE here keeps the blank image out of the reference latents.
    delete conditioning.vae;
    conditioning["images.image_1"] = add("pruna_empty_image", "EmptyImage", { width: 1024, height: 1024, batch_size: 1, color: 0 });
  }
  const useUpsampler = boolean(settings.upsamplePrompt, "Prompt upsampler");
  const vision = {};
  names.forEach((name, index) => {
    const n = index + 1;
    const image = add(`pruna_image_${n}`, "LoadImage", { image: name });
    conditioning[`images.image_${n}`] = image;
    if (useUpsampler) {
      const asset = images[index];
      const scale = Math.min(1, promptImageSize / Math.sqrt(asset.width * asset.height));
      const size = { width: Math.max(16, Math.round(asset.width * scale)), height: Math.max(16, Math.round(asset.height * scale)) };
      vision[`images.image${n}`] = add(`pruna_vision_${n}`, "ImageScale", { image, ...size, upscale_method: "lanczos", crop: "disabled" });
    }
  });
  if (useUpsampler) {
    const pictures = names.map((_, index) => `<Picture ${index + 1}>\n`).join("");
    const prompt = `${pictures}Aspect ratio: ${source ? `${width}:${height}` : settings.ratio}\nRequest: ${request}`;
    const upsampler = loadClip("pruna_upsampler", settings.upsampler, catalog.upsamplers, "Pruna prompt upsampler");
    conditioning.prompt = add("pruna_prompt", "TextGenerateV2", { clip: upsampler, prompt, ...vision, max_length: promptTokenLimit, sampling_mode: "off", thinking: true, use_default_template: true, mtp: "auto" });
  }
  if (visualRefmod) {
    conditioning.prompt = add("pruna_refmod_prompt", "StringConcatenate", {
      string_a: "Create the requested scene with the same subject as <Picture 1>. If the reference shows a person, preserve their recognizable face and apparent age.",
      string_b: conditioning.prompt, delimiter: "\n",
    });
  }
  const positive = add("pruna_conditioning", "MiniMaxH3ImageConditioning", conditioning);
  const guidedConditioning = settings.mode === "edit" ? applyVisualRefmod(graph, settings, catalog, positive, "pruna") : positive;
  const guider = add("pruna_guider", "BasicGuider", { model, conditioning: guidedConditioning });
  const samplerName = settings.sampler === "er_sde" ? PRUNA_DEFAULTS.sampler : settings.sampler ?? PRUNA_DEFAULTS.sampler;
  const sampler = add("pruna_sampler", "KSamplerSelect", {
    sampler_name: choice(samplerName, ["euler", "lcm"], "MiniMax H3 Image sampler"),
  });
  const sigmas = add("pruna_sigmas", "BasicScheduler", { model, scheduler: "simple", steps: 6, denoise: 1 });
  const noise = add("pruna_noise", "RandomNoise", { noise_seed: usedSeed });
  add("pruna_sample", "SamplerCustomAdvanced", { noise, guider, sampler, sigmas, latent_image: [positive[0], 1] });
  const decoded = add("pruna_decode", "VAEDecode", { samples: ["pruna_sample", 1], vae });
  const approved = add("47", "ArcshiftImageApproval", { images: decoded });
  add("69", "SaveImage", { images: approved, filename_prefix: "MiniMax-H3-Image" });
  const missing = [...new Set(Object.values(graph).map((node) => node.class_type))].filter((name) => !catalog.nodes.includes(name));
  if (missing.length) throw new InputError(`Missing ComfyUI nodes: ${missing.join(", ")}. MiniMax H3 Image requires ComfyUI 0.45.0 or later.`);
  return { prompt: graph, seed: usedSeed };
}
