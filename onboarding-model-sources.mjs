import { CHARACTER_SWAP_MODELS } from "./character-swap.mjs";
import { EDIT_DEFAULTS } from "./klein.mjs";
import { PRUNA_DEFAULTS } from "./pruna.mjs";
import { VIDEO_DEFAULTS } from "./video.mjs";
import { DEFAULTS } from "./workflow.mjs";

const h3Hub = "https://huggingface.co/Comfy-Org/MiniMax-H3-Image/blob/main";
const h3VideoHub = "https://huggingface.co/Comfy-Org/MiniMax-H3/blob/main";
const h3VideoRelease = "minimax_h3_fl2va_pruned_int8_convrot.safetensors";
const kromaRelease = "kroma-v0.3.1-turbo-opd-W8A8.safetensors";
const kreaTurboLocal = "krea2Turbo_fp8_scaled_v10.safetensors";
const kreaTurboRelease = "krea2_turbo_fp8_scaled.safetensors";
const kleinRelease = EDIT_DEFAULTS.model;
const kleinHub = "https://huggingface.co/Comfy-Org/Flux-2-Klein-9B/blob/main/split_files";
const characterSwapLora = CHARACTER_SWAP_MODELS.lora.split(/[\\/]/).at(-1);
const modelFilename = (name) => typeof name === "string" ? name.split(/[\\/]/).at(-1).toLowerCase() : "";

export function isOfficialKreaTurboModel(name) {
  const filename = modelFilename(name);
  return filename === kreaTurboLocal.toLowerCase() || filename === kreaTurboRelease;
}

export function isOfficialKleinModel(name) {
  return modelFilename(name) === kleinRelease;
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
        aliases: [`KLEIN 9b/${kleinRelease}`],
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
