import { readFileSync } from "node:fs";
import { DEFAULTS, InputError, number, text, file, choice, boolean, seed, loraStack, addLmNode, addFinishNode } from "./workflow.mjs";
import { inputAssetReference } from "./images.mjs";

const original = JSON.parse(readFileSync(new URL("./workflows/KLEIN EDIT.json", import.meta.url), "utf8"));
const node = (id) => original.nodes.find((item) => item.id === id);
const generation = original.definitions.subgraphs.find((item) => item.id === node(75).type);
export const EDIT_PRESETS = [
  { id: "original", name: "Default", text: "Rewrite the user's image-edit instruction clearly in English. Preserve the requested change and keep everything else unchanged. When a second image is provided, treat image 1 as the image to edit and image 2 as the reference. Return only the edit instruction." },
  { id: "precise", name: "Precise", text: "Turn the user's instruction into a precise image-edit prompt. Describe only the requested modifications. Preserve the subject's identity, pose, framing, lighting and background unless the user explicitly asks to change them. Return only the prompt in English." },
  { id: "reference", name: "Reference", text: "Write a concise English instruction for editing image 1 using details from image 2. Identify what to transfer from the reference, such as clothing, color, material or style. Preserve all unrelated details of image 1. Return only the instruction." },
];
export const EDIT_DEFAULTS = {
  ...structuredClone(DEFAULTS), prompt: "", model: "flux-2-klein-9b-fp8.safetensors",
  textEncoder: node(75).widgets_values[0], vae: node(75).widgets_values[1],
  steps: generation.nodes.find((item) => item.type === "Flux2Scheduler").widgets_values[0],
  sampler: generation.nodes.find((item) => item.type === "KSamplerSelect").widgets_values[0],
  cfg: 1, scheduler: "flux2", processingMP: 2, maskEnabled: false, maskAuto: true, maskMargin: 8, maskFeather: 8,
  maskModel: "sam3.1_multiplex_fp16.safetensors", maskTarget: "", lmEnabled: false, finishEnabled: false,
  lm: { ...structuredClone(DEFAULTS.lm), systemPrompt: EDIT_PRESETS[0].text, preset: EDIT_PRESETS[0].id },
};

export function validateImageAsset(asset, label, alignment = 16) {
  if (!inputAssetReference(asset?.name)) throw new InputError(`Upload a ${label.toLowerCase()} first.`);
  number(asset.width, `${label} width`, 16, 16384, true);
  number(asset.height, `${label} height`, 16, 16384, true);
  if (asset.width % alignment || asset.height % alignment || asset.width * asset.height > 16_000_000) throw new InputError(`${label}: choose a smaller processing size.`);
  return asset;
}
function checkNodes(graph, catalog) {
  const missing = [...new Set(Object.values(graph).map((item) => item.class_type))].filter((name) => !catalog.nodes.includes(name));
  if (missing.length) throw new InputError(`Missing ComfyUI nodes: ${missing.join(", ")}.`);
}

export function buildEditPrompt(settings, catalog, images) {
  if (!settings || typeof settings !== "object") throw new InputError("Editing settings are missing.");
  const instruction = text(settings.prompt, "Prompt");
  if (!instruction.trim()) throw new InputError("Enter an edit instruction.");
  const source = validateImageAsset(images.source, "Source image");
  const reference = images.reference ? validateImageAsset(images.reference, "Reference image") : null;
  const masked = boolean(settings.maskEnabled, "Mask");
  const graph = {};
  const add = (id, class_type, inputs, title = class_type) => { graph[id] = { class_type, inputs, _meta: { title } }; };
  const usedSeed = seed(settings.seed, settings.randomSeed, "Seed");
  add("source", "LoadImage", { image: source.name }, "Source image");
  add("19:1", "UNETLoader", { unet_name: file(settings.model, catalog.models, "Base model"), weight_dtype: "default" });
  add("19:13", "CLIPLoader", { clip_name: file(settings.textEncoder, catalog.textEncoders, "Text encoder"), type: "flux2", device: "default" });
  add("19:4", "VAELoader", { vae_name: file(settings.vae, catalog.vaes, "VAE") });
  add("55", "Power Lora Loader (rgthree)", loraStack(settings, catalog), "LoRAs");
  if (boolean(settings.lmEnabled, "LM Studio")) addLmNode(add, settings, instruction);
  add("6", "CLIPTextEncode", { clip: ["55", 1], text: settings.lmEnabled ? ["36", 0] : instruction });
  add("17", "ConditioningZeroOut", { conditioning: ["6", 0] });

  let image = ["source", 0];
  let mask;
  let region = { x: 0, y: 0, width: source.width, height: source.height };
  if (masked) {
    const asset = validateImageAsset(images.mask, "Mask");
    if (asset.width !== source.width || asset.height !== source.height) throw new InputError("The mask must match the source image size.");
    if (!settings.region) throw new InputError("Select an area to edit first.");
    region = Object.fromEntries(["x", "y", "width", "height"].map((key) => [key, number(settings.region[key], `Mask ${key}`, key === "x" || key === "y" ? 0 : 16, 16384, true)]));
    if (Object.values(region).some((value) => value % 16) || region.x + region.width > source.width || region.y + region.height > source.height) throw new InputError("The mask region must stay inside the source image.");
    add("mask_load", "LoadImage", { image: asset.name });
    add("mask", "ImageToMask", { image: ["mask_load", 0], channel: "red" });
    add("crop", "ImageCrop", { image, ...region }, "Edit area with context");
    add("crop_mask", "CropMask", { mask: ["mask", 0], ...region });
    image = ["crop", 0]; mask = ["crop_mask", 0];
  }
  add("reference_encode", "VAEEncode", { pixels: image, vae: ["19:4", 0] });
  let positive = ["6", 0], negative = ["17", 0];
  const condition = (name, latent) => {
    add(`${name}_positive`, "ReferenceLatent", { conditioning: positive, latent });
    add(`${name}_negative`, "ReferenceLatent", { conditioning: negative, latent });
    positive = [`${name}_positive`, 0]; negative = [`${name}_negative`, 0];
  };
  condition("base", ["reference_encode", 0]);
  if (reference) {
    add("reference", "LoadImage", { image: reference.name }, "Reference image");
    add("reference_2_encode", "VAEEncode", { pixels: ["reference", 0], vae: ["19:4", 0] });
    condition("reference_2", ["reference_2_encode", 0]);
  }
  add("19:10", masked ? "SetLatentNoiseMask" : "EmptyFlux2LatentImage", masked
    ? { samples: ["reference_encode", 0], mask }
    : { width: region.width, height: region.height, batch_size: 1 });
  add("noise", "RandomNoise", { noise_seed: usedSeed });
  add("guider", "CFGGuider", { model: ["55", 0], positive, negative, cfg: number(settings.cfg, "CFG", 0, 100) });
  add("sampler", "KSamplerSelect", { sampler_name: choice(settings.sampler, catalog.samplers, "Sampler") });
  add("sigmas", "Flux2Scheduler", { steps: number(settings.steps, "Steps", 1, 10000, true), width: region.width, height: region.height });
  add("2", "SamplerCustomAdvanced", { noise: ["noise", 0], guider: ["guider", 0], sampler: ["sampler", 0], sigmas: ["sigmas", 0], latent_image: ["19:10", 0] });
  add("3", "VAEDecode", { samples: ["2", 0], vae: ["19:4", 0] });
  image = ["3", 0];
  if (boolean(settings.finishEnabled, "Photo Finish")) { addFinishNode(add, settings, image); image = ["48", 0]; }
  if (masked) {
    add("composite", "ImageCompositeMasked", { destination: ["source", 0], source: image, mask, x: region.x, y: region.y, resize_source: false }, "Preserve outside the mask");
    image = ["composite", 0];
  }
  add("47", "ArcshiftImageApproval", { images: image }, "Review image");
  add("69", "ArcshiftSaveImageMinimal", { images: ["47", 0], filename_prefix: "ComfyUI" }, "Save approved image");
  checkNodes(graph, catalog);
  return { prompt: graph, seed: usedSeed };
}

export function buildMaskPrompt(settings, catalog, source) {
  validateImageAsset(source, "Source image");
  const target = text(settings.target, "Selection", 200).trim();
  if (!target) throw new InputError("Describe what to select.");
  const graph = {
    source: { class_type: "LoadImage", inputs: { image: source.name } },
    sam: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: file(settings.model, catalog.maskModels, "SAM model") } },
    text: { class_type: "CLIPTextEncode", inputs: { clip: ["sam", 1], text: target } },
    detect: { class_type: "SAM3_Detect", inputs: { model: ["sam", 0], image: ["source", 0], conditioning: ["text", 0], threshold: 0.35, refine_iterations: 2, individual_masks: false } },
    mask_image: { class_type: "MaskToImage", inputs: { mask: ["detect", 0] } },
    mask_preview: { class_type: "ArcshiftPreviewImage", inputs: { images: ["mask_image", 0] } },
  };
  checkNodes(graph, catalog);
  return { prompt: graph };
}
