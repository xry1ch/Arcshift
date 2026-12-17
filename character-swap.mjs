import { inputAssetReference } from "./images.mjs";
import { PRUNA_DEFAULTS, PRUNA_MEGAPIXELS, buildPrunaPrompt } from "./pruna.mjs";
import { InputError, boolean, choice, file, text } from "./workflow.mjs";

export const CHARACTER_SWAP_DEFAULTS = { characterProfileId: "", prompt: "", gridEnabled: false, prunaMP: "16", upsamplePrompt: false, seed: 0, randomSeed: true, loras: [] };
export const CHARACTER_SWAP_IDENTITY_MODES = ["mosaic", "individual"];
export const CHARACTER_SWAP_MODELS = {
  model: "minimax_h3_image_pruned_w4a8.safetensors",
  textEncoder: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
  vae: "minimax_h3_image_vae_fp16.safetensors",
  upsampler: "p-h3-image_prompt_upsampler_w4a8.safetensors",
  lora: "H3 I\\minimax_h3_image_character_swap_multiple_by_color_fro_v0.1.safetensors",
};
export const CHARACTER_SWAP_CLASSES = ["MiniMaxH3ImageConditioning", "UNETLoader", "LoraLoaderModelOnly", "CLIPLoader", "VAELoader",
  "BasicGuider", "KSamplerSelect", "BasicScheduler", "RandomNoise", "SamplerCustomAdvanced", "VAEDecode",
  "ArcshiftImageApproval", "SaveImage"];
export const CHARACTER_SWAP_UPSAMPLER_CLASSES = ["TextGenerateV2", "ImageScale"];
export const CHARACTER_SWAP_OUTPUT = "Character-Swap";

function requireNodes(catalog, nodes) {
  const missing = nodes.filter((name) => !catalog.nodes.includes(name));
  if (missing.length) throw new InputError(`Character Swap needs these ComfyUI nodes: ${missing.join(", ")}.`);
}

export function findCharacterSwapModel(expected, options) {
  const normalize = (name) => name.replaceAll("\\", "/").toLowerCase();
  const path = normalize(expected), filename = path.split("/").at(-1);
  return options.find((name) => normalize(name) === path)
    || options.find((name) => normalize(name).split("/").at(-1) === filename);
}

export function characterSwapModels(catalog) {
  requireNodes(catalog, [...CHARACTER_SWAP_CLASSES, "LoadImage"]);
  const installed = (key, options, label) => {
    const expected = CHARACTER_SWAP_MODELS[key];
    return file(findCharacterSwapModel(expected, options) || expected, options, label);
  };
  return {
    model: installed("model", catalog.models, "MiniMax H3 Image checkpoint"),
    textEncoder: installed("textEncoder", catalog.textEncoders, "MiniMax H3 Image text encoder"),
    vae: installed("vae", catalog.vaes, "MiniMax H3 Image VAE"),
    lora: installed("lora", catalog.loras, "Required Character Swap LoRA"),
  };
}

export function characterSwapUpsampler(catalog) {
  requireNodes(catalog, CHARACTER_SWAP_UPSAMPLER_CLASSES);
  return file(CHARACTER_SWAP_MODELS.upsampler, catalog.upsamplers, "Character Swap prompt upsampler");
}

export function characterIdentityInput(settings) {
  if (!settings.characterProfileId) throw new InputError("Select a saved Character Swap profile first.");
  const identityPhotoIds = settings.identityPhotoIds;
  if (!Array.isArray(identityPhotoIds) || identityPhotoIds.length < 2 || identityPhotoIds.length > 6
    || identityPhotoIds.some((id) => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id))) {
    throw new InputError("Select the character again to load its identity photos.");
  }
  const identityMode = settings.identityMode === undefined ? undefined
    : choice(settings.identityMode, CHARACTER_SWAP_IDENTITY_MODES, "Identity photo mode");
  return { characterProfileId: settings.characterProfileId, identityPhotoIds, identityMode };
}

export function characterSwapInput(settings) {
  const identity = characterIdentityInput(settings);
  if (!inputAssetReference(settings.source)) throw new InputError("Attach a pose image first.");
  const references = settings.references ?? [];
  if (!Array.isArray(references) || references.length > 4 || references.some((name) => !inputAssetReference(name))) {
    throw new InputError("Choose up to four additional reference images.");
  }
  return {
    ...identity,
    source: settings.source,
    references,
    prompt: text(settings.prompt ?? CHARACTER_SWAP_DEFAULTS.prompt, "Prompt").trim(),
    prunaMP: choice(settings.prunaMP ?? CHARACTER_SWAP_DEFAULTS.prunaMP, PRUNA_MEGAPIXELS, "Megapixels"),
    upsamplePrompt: boolean(settings.upsamplePrompt ?? CHARACTER_SWAP_DEFAULTS.upsamplePrompt, "Expand prompt"),
    seed: settings.seed ?? CHARACTER_SWAP_DEFAULTS.seed,
    randomSeed: settings.randomSeed ?? CHARACTER_SWAP_DEFAULTS.randomSeed,
    loras: settings.loras,
  };
}

export function buildCharacterSwapPrompt(settings, catalog, source, identityImages, references) {
  const { lora, ...models } = characterSwapModels(catalog);
  const { loras = CHARACTER_SWAP_DEFAULTS.loras } = settings;
  if (!Array.isArray(loras) || loras.length > 63) throw new InputError("Character Swap supports up to 63 extra LoRAs.");
  const extras = loras.filter((entry) => typeof entry?.name !== "string" || !findCharacterSwapModel(lora, [entry.name]));
  const upsampler = settings.upsamplePrompt ? characterSwapUpsampler(catalog) : "";
  const identityPictures = identityImages.map((_, index) => `<Picture ${index + 2}>`).join(", ");
  const subject = identityImages.length === 1 ? `the person shown in ${identityPictures}`
    : `the same person shown across ${identityPictures}`;
  const extraPictures = references.map((_, index) => `<Picture ${index + identityImages.length + 2}>`).join(", ");
  const hasChanges = Boolean(settings.prompt || extraPictures);
  const exception = hasChanges ? ", except for the specific changes requested below" : "";
  const originalClothes = hasChanges ? "kept from" : "that are visible in";
  const request = [
    `Edit <Picture 1>. Change the whole person's identity to match the face, hair and build of ${subject}.`,
    `The replacement person wears the exact complete outfit and accessories from <Picture 1>${exception}.`,
    settings.upsamplePrompt && `Describe the clothes and accessories ${originalClothes} <Picture 1> in concrete visual terms in the final description: name each garment, its colors, coverage, fastenings and layers.`,
    `Use ${identityPictures} only for the person's identity. Preserve the pose, camera framing, lighting and surroundings from <Picture 1>${exception}.`,
    extraPictures && `Use ${extraPictures} only for the clothing, objects or details they are provided to change. Preserve the rest of the outfit from <Picture 1>.`,
    settings.upsamplePrompt && "Write the final edit instruction as one concise paragraph.",
    settings.prompt && `Apply these requested changes first: ${settings.prompt}`,
  ].filter(Boolean).join(" ");
  const pictures = [...identityImages, ...references];
  const built = buildPrunaPrompt({
    ...PRUNA_DEFAULTS, ...models, mode: "edit", prunaMP: settings.prunaMP, sampler: "lcm", refmod: "",
    upsamplePrompt: settings.upsamplePrompt, upsampler,
    source: source.name, references: pictures.map(({ name }) => name), prompt: request,
    seed: settings.seed, randomSeed: settings.randomSeed,
    loras: [{ name: lora, strength: 1, enabled: true }, ...extras],
  }, catalog, [source, ...pictures], { promptImageSize: 768, promptTokenLimit: 512 });
  built.prompt["69"].inputs.filename_prefix = CHARACTER_SWAP_OUTPUT;
  return built;
}
