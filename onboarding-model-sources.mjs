import { CHARACTER_SWAP_MODELS } from "./character-swap.mjs";
import { EDIT_DEFAULTS } from "./klein.mjs";
import { PRUNA_DEFAULTS } from "./pruna.mjs";
import { QWEN_EDIT_DEFAULTS } from "./qwen-image-edit.mjs";
import { VIDEO_DEFAULTS } from "./video.mjs";
import { videoEditPatterns } from "./video-edit.mjs";
import { DEFAULTS } from "./workflow.mjs";

const h3Hub = "https://huggingface.co/Comfy-Org/MiniMax-H3-Image/blob/main";
const h3VideoHub = "https://huggingface.co/Comfy-Org/MiniMax-H3/blob/main";
const h3VideoRelease = "minimax_h3_fl2va_pruned_int8_convrot.safetensors";
const kromaRelease = "kroma-v0.3.1-turbo-opd-W8A8.safetensors";
const kreaTurboLocal = "krea2Turbo_fp8_scaled_v10.safetensors";
const kreaTurboRelease = "krea2_turbo_fp8_scaled.safetensors";
const kleinRelease = EDIT_DEFAULTS.model;
const kleinHub = "https://huggingface.co/Comfy-Org/Flux-2-Klein-9B/blob/main/split_files";
const qwenImageHub = "https://huggingface.co/Comfy-Org/Qwen-Image-2.1/blob/main";
const characterSwapLora = CHARACTER_SWAP_MODELS.lora.split(/[\\/]/).at(-1);
export const modelPathKey = (name) => name.replaceAll("\\", "/").toLowerCase();
const modelFilename = (name) => typeof name === "string" ? name.split(/[\\/]/).at(-1).toLowerCase() : "";

export function isOfficialKreaTurboModel(name) {
  const filename = modelFilename(name);
  return filename === kreaTurboLocal.toLowerCase() || filename === kreaTurboRelease;
}

export function isExactModelFile(file, candidate) {
  return modelPathKey(candidate) === modelPathKey(file.filename);
}

export function isRecommendedFile(file, candidate) {
  const name = modelFilename(candidate);
  return name === modelFilename(file.filename) || name === modelFilename(file.sourceFilename);
}

export function matchesModelFile(packId, file, candidate, families) {
  const name = modelFilename(candidate);
  if (!name) return false;
  if (name === modelFilename(file.filename)) return true;
  if (packId === "character-swap") return false;
  if (file.aliases?.some((alias) => modelFilename(alias) === name)) return true;
  if (!/\.(?:safetensors|sft|ckpt|pt2?|pth|bin|pkl)$/.test(name)) return false;
  if (packId === "video-edit") return videoEditPatterns[modelField(file)].test(name);
  if (file.id === "h3-ref2va") return videoEditPatterns.model.test(name) && /h3/i.test(name) && !/(lora|vae|upsampler)/i.test(name);

  const stem = name.replace(/[^a-z0-9]/g, "");
  if (file.folder === "diffusion_models" && (name.includes("ref2va") || /(?:^|[_-])(vae|lora|upsampler)[_-]|^qwen3vl/.test(name))) return false;
  if (file.id === "krea2-model" && isOfficialKreaTurboModel(name)) return false;
  const key = modelPathKey(candidate);
  const family = families?.[file.folder === "diffusion_models" || key.startsWith("@root/") ? key : file.folder + "/" + key];
  if (family) {
    if (file.folder !== "diffusion_models") return file.id === family;
    if (file.id === "krea2-official") return false;
    return family === packId || (packId === "h3-image" && family === "h3-video");
  }
  const h3Image = name.startsWith("minimax_h3_image_");
  const h3Video = !h3Image && (name === modelFilename(VIDEO_DEFAULTS.model) || /minimax.*h3/.test(name));
  switch (file.id) {
    case "krea2-model": return /^krea2(?!\d)/.test(stem);
    case "klein-model": return /^(flux2)?klein9b/.test(stem);
    case "krea2-text-encoder": return stem.startsWith("qwen3vl4b");
    case "krea2-vae": return stem.startsWith("wan21vae");
    case "klein-text-encoder": return stem.startsWith("qwen38b");
    case "klein-vae": return stem.startsWith("flux2vae");
    case "h3-image-model": return h3Image || h3Video;
    case "h3-video-model": return h3Video;
    case "h3-image-text-encoder": return stem.startsWith("qwen3vl32b") && stem.includes("minimaxh3");
    case "h3-image-vae": return name.startsWith("minimax_h3_image_vae_");
    case "h3-video-vae": return name.startsWith("minimax_h3_video_vae_");
    case "h3-video-audio-vae": return name.startsWith("minimax_h3_audio_vae_");
    default: return false;
  }
}

// Byte counts come from the linked files' Git LFS pointers. Dates are their uploads on Hugging Face.
const h3TextEncoder = {
  id: "h3-image-text-encoder",
  name: "Qwen3-VL 32B (NVFP4 AWQ)",
  filename: PRUNA_DEFAULTS.textEncoder,
  folder: "text_encoders",
  bytes: 15_687_142_551,
  sourceUrl: `${h3Hub}/text_encoders/${PRUNA_DEFAULTS.textEncoder}`,
  sourceDate: "2026-11-10",
};

const h3Image = {
  id: "h3-image",
  name: "MiniMax H3 Image",
  files: [
    {
      id: "h3-image-model",
      name: "MiniMax H3 Image (W4A8)",
      filename: PRUNA_DEFAULTS.model,
      folder: "diffusion_models",
      aliases: [
        "minimax_h3_image_pruned_bf16.safetensors",
        "minimax_h3_image_pruned_int8_convrot.safetensors",
        "minimax_h3_image_pruned_nvfp4.safetensors",
      ],
      bytes: 12_549_794_530,
      sourceUrl: `${h3Hub}/diffusion_models/${PRUNA_DEFAULTS.model}`,
      sourceDate: "2026-11-10",
    },
    h3TextEncoder,
    {
      id: "h3-image-vae",
      name: "MiniMax H3 Image VAE",
      filename: PRUNA_DEFAULTS.vae,
      folder: "vae",
      bytes: 1_168_505_312,
      sourceUrl: `${h3Hub}/vae/${PRUNA_DEFAULTS.vae}`,
      sourceDate: "2026-11-09",
    },
  ],
};

export const CHARACTER_SWAP_PACK = {
  id: "character-swap",
  name: "Character Swap",
  files: [
    ...h3Image.files,
    {
      id: "h3-image-character-swap-lora",
      name: "Character Swap LoRA",
      filename: CHARACTER_SWAP_MODELS.lora,
      folder: "loras",
      aliases: [characterSwapLora],
      bytes: 74_922_840,
      sourceUrl: `https://huggingface.co/Alissonerdx/Minimax-H3-ComfyUI/blob/main/loras/${characterSwapLora}`,
      sourceDate: "2026-11-15",
    },
  ],
};

export const GENERATION_PACKS = [
  {
    id: "krea2",
    name: "Krea 2",
    files: [
      {
        id: "krea2-model",
        name: "Kroma Turbo OPD (W8A8)",
        filename: DEFAULTS.model,
        folder: "diffusion_models",
        // Keep detecting the existing local name. The linked file is the public compatible quantization.
        sourceFilename: kromaRelease,
        aliases: [`KREA 2/${kromaRelease}`],
        bytes: 13_494_715_223,
        sourceUrl: `https://huggingface.co/Clybius/Kroma-Quantizations/blob/main/${kromaRelease}`,
        sourceDate: "2026-10-06",
      },
      {
        id: "krea2-official",
        name: "Krea 2 Turbo (official FP8)",
        filename: kreaTurboLocal,
        folder: "diffusion_models",
        sourceFilename: kreaTurboRelease,
        aliases: [kreaTurboRelease, `KREA 2/${kreaTurboLocal}`, `KREA 2/${kreaTurboRelease}`],
        bytes: 13_141_730_784,
        sourceUrl: `https://huggingface.co/Comfy-Org/Krea-2/blob/main/diffusion_models/${kreaTurboRelease}`,
        sourceDate: "2026-06-17",
      },
      {
        id: "krea2-text-encoder",
        name: "Qwen3-VL 4B (FP8)",
        filename: DEFAULTS.textEncoder,
        folder: "text_encoders",
        bytes: 5_242_467_968,
        sourceUrl: "https://huggingface.co/Comfy-Org/Qwen3-VL/blob/main/text_encoders/qwen3vl_4b_fp8_scaled.safetensors",
        sourceDate: "2026-06-03",
      },
      {
        id: "krea2-vae",
        name: "Wan 2.1 VAE",
        filename: DEFAULTS.vae,
        folder: "vae",
        bytes: 253_815_318,
        sourceUrl: "https://huggingface.co/Comfy-Org/Wan-2.1/blob/main/split_files/vae/wan_2.1_vae.safetensors",
        sourceDate: "2025-02-25",
      },
    ],
  },
  h3Image,
];

export const EDIT_PACKS = [
  {
    id: "klein",
    name: "Klein 9B",
    files: [
      {
        id: "klein-model",
        name: "FLUX.2 Klein 9B (FP8)",
        filename: kleinRelease,
        folder: "diffusion_models",
        aliases: [`KLEIN 9b/${kleinRelease}`, "flux-2-klein-9b.safetensors"],
        bytes: 9_433_061_528,
        requiresAuthentication: true,
        sourceUrl: `https://huggingface.co/black-forest-labs/FLUX.2-klein-9b-fp8/blob/main/${kleinRelease}`,
        sourceDate: "2026-01-15",
      },
      {
        id: "klein-text-encoder",
        name: "Qwen3 8B (FP8 mixed)",
        filename: EDIT_DEFAULTS.textEncoder,
        folder: "text_encoders",
        bytes: 8_664_848_742,
        sourceUrl: `${kleinHub}/text_encoders/${EDIT_DEFAULTS.textEncoder}`,
        sourceDate: "2026-01-15",
      },
      {
        id: "klein-vae",
        name: "FLUX.2 VAE",
        filename: EDIT_DEFAULTS.vae,
        folder: "vae",
        bytes: 336_211_292,
        sourceUrl: `${kleinHub}/vae/${EDIT_DEFAULTS.vae}`,
        sourceDate: "2026-01-15",
      },
    ],
  },
  h3Image,
  {
    id: "qwen-image-2.1",
    name: "Qwen Image 2.1",
    files: [
      {
        id: "qwen-image-2.1-model",
        name: "Qwen Image 2.1 (INT8 ConvRot)",
        filename: QWEN_EDIT_DEFAULTS.model,
        folder: "diffusion_models",
        aliases: [
          "qwen_image_2.1_bf16.safetensors",
          "qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors",
          "qwen-image-2.1-step90000-FP8-comfy.safetensors",
          "qwen-image-2.1-step90000-NVFP4-comfy.safetensors",
          "chatrlabs_qwen_image21_step90000_bf16.safetensors",
        ],
        bytes: 7_256_783_064,
        sourceUrl: `${qwenImageHub}/diffusion_models/${QWEN_EDIT_DEFAULTS.model}`,
        sourceDate: "2026-09-19",
      },
      {
        id: "qwen-image-2.1-text-encoder",
        name: "Qwen3-VL 8B (INT8 ConvRot)",
        filename: QWEN_EDIT_DEFAULTS.textEncoder,
        folder: "text_encoders",
        aliases: ["qwen3vl_8b_bf16.safetensors", "qwen3vl_8b_w4a8.safetensors"],
        bytes: 9_350_798_360,
        sourceUrl: `${qwenImageHub}/text_encoders/${QWEN_EDIT_DEFAULTS.textEncoder}`,
        sourceDate: "2026-09-15",
      },
      {
        id: "qwen-image-2.1-vae",
        name: "Qwen Image 2.1 VAE (BF16)",
        filename: QWEN_EDIT_DEFAULTS.vae,
        folder: "vae",
        bytes: 675_509_688,
        sourceUrl: `${qwenImageHub}/vae/${QWEN_EDIT_DEFAULTS.vae}`,
        sourceDate: "2026-09-18",
      },
    ],
  },
];

export const VIDEO_PACKS = [
  {
    id: "h3-video",
    name: "MiniMax H3 Video",
    files: [
      {
        id: "h3-video-model",
        name: "MiniMax H3 Video (FL2VA)",
        filename: h3VideoRelease,
        folder: "diffusion_models",
        aliases: [`H3/${h3VideoRelease}`, VIDEO_DEFAULTS.model],
        bytes: 20_970_379_616,
        sourceUrl: `${h3VideoHub}/diffusion_models/${h3VideoRelease}`,
        sourceDate: "2026-07-30",
      },
      h3TextEncoder,
      {
        id: "h3-video-vae",
        name: "MiniMax H3 Video VAE",
        filename: VIDEO_DEFAULTS.vae,
        folder: "vae",
        bytes: 5_207_808_496,
        sourceUrl: `${h3VideoHub}/vae/${VIDEO_DEFAULTS.vae}`,
        sourceDate: "2026-07-30",
      },
      {
        id: "h3-video-audio-vae",
        name: "MiniMax H3 Audio VAE",
        filename: VIDEO_DEFAULTS.audioVae,
        folder: "vae",
        setting: "audioVae",
        bytes: 605_254_808,
        sourceUrl: `${h3VideoHub}/vae/${VIDEO_DEFAULTS.audioVae}`,
        sourceDate: "2026-07-30",
      },
    ],
  },
];

const ref2va = "minimax_h3_ref2va_pruned_int8_convrot.safetensors";
const sam = "sam3.1_multiplex_fp16.safetensors";
export const VIDEO_REFERENCE_PACK = {
  id: "h3-reference",
  name: "Video with references",
  files: [
    {
      id: "h3-ref2va", name: "MiniMax H3 Video (REF2VA)", filename: ref2va,
      folder: "diffusion_models", aliases: [`H3/${ref2va}`], bytes: 20_970_379_616,
      sourceUrl: `${h3VideoHub}/diffusion_models/${ref2va}`, sourceDate: "2026-07-30",
    },
    ...VIDEO_PACKS[0].files.slice(1),
  ],
};

export const VIDEO_EDIT_PACK = {
  id: "video-edit",
  name: "Video Edit",
  files: [
    ...VIDEO_REFERENCE_PACK.files,
    { ...GENERATION_PACKS[0].files.find(({ id }) => id === "krea2-text-encoder"), setting: "vision", name: "Qwen3-VL 4B (vision)" },
    {
      id: "sam3.1", name: "SAM 3.1 Multiplex (FP16)", setting: "sam", filename: sam,
      folder: "checkpoints", bytes: 1_745_546_848,
      sourceUrl: `https://huggingface.co/Comfy-Org/sam3.1/blob/main/checkpoints/${sam}`, sourceDate: "2026-04-14",
    },
  ],
};

const fileSettings = { diffusion_models: "model", text_encoders: "textEncoder", vae: "vae", loras: "lora" };
export const modelField = ({ folder, setting }) => setting || fileSettings[folder];
