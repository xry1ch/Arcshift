import assert from "node:assert/strict";
import test from "node:test";
import { CHARACTER_SWAP_CLASSES, CHARACTER_SWAP_MODELS, characterSwapModels } from "../character-swap.mjs";
import { QWEN_EDIT_CLASSES, QWEN_EDIT_DEFAULTS } from "../qwen-image-edit.mjs";
import { VIDEO_DEFAULTS } from "../video.mjs";
import { workspaceModelPlan, workspaceModelStatus } from "../workspace-models.mjs";
import { modelPackPanel, workspaceNodeClasses, workspaceNodeStatus } from "../workspace-nodes.mjs";

const loaders = ["UNETLoader", "CLIPLoader", "VAELoader", "LoraLoaderModelOnly"];
test("H3 separates renamed image, video and audio VAEs by header", () => {
  const vaes = ["A.safetensors", "B.safetensors", "C.safetensors"];
  const families = { "vae/a.safetensors": "h3-image-vae", "vae/b.safetensors": "h3-video-vae", "vae/c.safetensors": "h3-video-audio-vae" };
  const catalog = { nodes: loaders, families, vaes, audioVaes: vaes };
  const video = workspaceModelStatus("video", catalog).modelChoices;
  assert.deepEqual(video.vae, [vaes[1]]);
  assert.deepEqual(video.audioVae, [vaes[2]]);
  assert.deepEqual(workspaceModelStatus("pruna", catalog).modelChoices.vae, [vaes[0]]);
});

test("H3 discovers renamed encoders by header and Heretic by filename on older nodes", () => {
  const textEncoders = ["Custom.safetensors", "qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors"];
  const families = { "text_encoders/custom.safetensors": "h3-image-text-encoder" };
  for (const panel of ["video", "pruna"]) {
    const catalog = { nodes: loaders, families, textEncoders: [...textEncoders, "qwen3vl_4b.safetensors"] };
    assert.deepEqual(workspaceModelStatus(panel, catalog).modelChoices.textEncoder, textEncoders);
  }
});
const krea = {
  nodes: loaders,
  models: ["Custom.safetensors", "krea2_turbo_fp8_scaled.safetensors"],
  families: { "custom.safetensors": "krea2" },
  textEncoders: ["qwen_3_8b_fp8mixed.safetensors", "Encoders/Qwen3-VL-4B-BF16.safetensors"],
  vaes: ["flux2-vae.safetensors", "wan_2.1_vae.safetensors"],
};

test("Krea workspaces use the same compatible files, with both base downloads as alternatives", () => {
  for (const panel of ["generation", "i2i", "character"]) {
    const ready = workspaceModelStatus(panel, krea);
    assert.equal(ready.modelSetup, null);
    assert.deepEqual(ready.modelChoices.model, [krea.models[1], krea.models[0]]);
    assert.deepEqual(ready.modelChoices.textEncoder, [krea.textEncoders[1]]);
    assert.deepEqual(ready.modelChoices.vae, [krea.vaes[1]]);
    const { modelSetup } = workspaceModelStatus(panel, { ...krea, models: [], textEncoders: [krea.textEncoders[0]] });
    assert.deepEqual(modelSetup, {
      stage: "models", packId: "krea2", name: "Krea 2",
      fileIds: ["krea2-model", "krea2-official", "krea2-text-encoder"],
    });
  }
});

test("saved alternate Krea and Klein encoder paths count only while ComfyUI lists them", () => {
  const klein = {
    nodes: loaders,
    models: ["Custom.safetensors"],
    families: { "custom.safetensors": "klein" },
    textEncoders: ["Encoders/My encoder.safetensors"],
    vaes: ["VAE/My VAE.safetensors"],
  };
  assert.deepEqual(workspaceModelStatus("edit", klein).modelSetup.fileIds, ["klein-text-encoder", "klein-vae"]);
  const withHints = workspaceModelStatus("edit", klein, undefined, {
    textEncoder: "encoders\\my encoder.safetensors", vae: "vae\\my vae.safetensors",
  });
  assert.equal(withHints.modelSetup, null);
  assert.deepEqual(withHints.modelChoices.textEncoder, klein.textEncoders);
  assert.deepEqual(workspaceModelStatus("edit", klein, undefined, {
    textEncoder: "Custom.safetensors", vae: "Other/My VAE.safetensors",
  }).modelSetup.fileIds, ["klein-text-encoder", "klein-vae"]);
});

test("model family follows the weights even when custom checkpoints share a misleading folder", () => {
  const models = ["KLEIN 9b/Portrait.safetensors", "KLEIN 9b/Anime.safetensors", "KLEIN 9b/Unknown.safetensors"];
  const families = { "klein 9b/portrait.safetensors": "klein", "klein 9b/anime.safetensors": "qwen-image-2.1" };
  const catalog = { nodes: loaders, models, families };
  assert.deepEqual(workspaceModelStatus("qwen", catalog).modelChoices.model, [models[1]]);
  assert.deepEqual(workspaceModelStatus("edit", catalog).modelChoices.model, [models[0]]);
  assert.deepEqual(workspaceModelStatus("video", { ...catalog, models: ["H3/Unknown.safetensors"] }).modelChoices.model, []);
  assert.deepEqual(workspaceModelStatus("generation", { ...catalog, models: ["KREA 2/Unknown.safetensors"] }).modelChoices.model, []);
});

test("Qwen Image Edit only offers compatible weights and prefers the official INT8 checkpoint", () => {
  const base = `Qwen\\${QWEN_EDIT_DEFAULTS.model}`;
  const bf16 = "Qwen/qwen_image_2.1_bf16.safetensors";
  const alternate = "Qwen/qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors";
  const turbo = "qwen_image_2.1_turbo_int8_convrot.safetensors";
  const foreign = "Qwen/qwen_image_edit_2511_bf16.safetensors";
  const qwen = {
    nodes: loaders,
    models: [alternate, turbo, foreign, base, bf16],
    textEncoders: [krea.textEncoders[0], QWEN_EDIT_DEFAULTS.textEncoder],
    vaes: [krea.vaes[0], QWEN_EDIT_DEFAULTS.vae],
  };
  assert.deepEqual(workspaceModelStatus("qwen", qwen), {
    modelSetup: null,
    modelChoices: { model: [base, alternate, bf16], textEncoder: [QWEN_EDIT_DEFAULTS.textEncoder], vae: [QWEN_EDIT_DEFAULTS.vae] },
  });
  const onlyAlternate = workspaceModelStatus("qwen", { ...qwen, models: [turbo, foreign, alternate] });
  assert.equal(onlyAlternate.modelSetup, null);
  assert.deepEqual(onlyAlternate.modelChoices.model, [alternate]);
  assert.deepEqual(workspaceModelStatus("qwen", { ...qwen, models: [turbo, foreign] }).modelSetup, {
    stage: "edit", packId: "qwen-image-2.1", name: "Qwen Image 2.1", fileIds: ["qwen-image-2.1-model"],
  });
});

test("Qwen setup reports missing ComfyUI core nodes with update guidance", () => {
  const panel = modelPackPanel["qwen-image-2.1"];
  assert.deepEqual(new Set(workspaceNodeClasses(panel, { requiredOnly: true })), new Set(QWEN_EDIT_CLASSES));
  const loaded = new Set(QWEN_EDIT_CLASSES.filter((node) => node !== "TextEncodeQwenImage21"));
  const missing = workspaceNodeStatus(panel, loaded, { installAvailable: true }).filter(({ installed, required }) => required && !installed);
  assert.equal(missing.length, 1);
  assert.deepEqual(missing[0].missing, ["TextEncodeQwenImage21"]);
  assert.equal(missing[0].source, "core");
  assert.equal(missing[0].installable, false);
  assert.equal(missing[0].url, "https://docs.comfy.org/installation/update_comfyui");
});

test("H3 Image accepts configurable variants, while Swap requires the fixed weights and its LoRA", () => {
  const files = {
    nodes: loaders,
    models: [CHARACTER_SWAP_MODELS.model],
    textEncoders: [CHARACTER_SWAP_MODELS.textEncoder],
    vaes: [CHARACTER_SWAP_MODELS.vae],
    loras: [],
  };
  assert.equal(workspaceModelStatus("pruna", files).modelSetup, null);
  assert.deepEqual(workspaceModelStatus("character-swap", files).modelSetup, {
    stage: "character-swap", packId: "character-swap", name: "Character Swap",
    fileIds: ["h3-image-character-swap-lora"],
  });
  const alternate = {
    ...files,
    models: ["minimax_h3_image_pruned_bf16.safetensors"],
    loras: [`Other/${CHARACTER_SWAP_MODELS.lora.split("\\").at(-1)}`],
  };
  assert.equal(workspaceModelStatus("pruna", alternate).modelSetup, null);
  assert.deepEqual(workspaceModelStatus("character-swap", alternate).modelSetup.fileIds, ["h3-image-model"]);
  const videoWeights = { ...alternate, models: [VIDEO_DEFAULTS.model] };
  assert.equal(workspaceModelStatus("pruna", videoWeights).modelSetup, null);
  const nested = {
    ...alternate,
    nodes: [...CHARACTER_SWAP_CLASSES, "LoadImage"],
    models: [`Mounted/${CHARACTER_SWAP_MODELS.model}`],
    textEncoders: [`Mounted/${CHARACTER_SWAP_MODELS.textEncoder}`],
    vaes: [`Mounted/${CHARACTER_SWAP_MODELS.vae}`],
  };
  assert.equal(workspaceModelStatus("character-swap", nested).modelSetup, null);
  assert.deepEqual(characterSwapModels(nested), {
    model: nested.models[0], textEncoder: nested.textEncoders[0], vae: nested.vaes[0], lora: nested.loras[0],
  });
  assert.equal(characterSwapModels({ ...nested, models: [...nested.models, CHARACTER_SWAP_MODELS.model] }).model, CHARACTER_SWAP_MODELS.model);
});

test("video requires its audio VAE and setup status stays separate from connection failures", () => {
  assert.deepEqual(workspaceModelStatus("generation", null), {});
  assert.deepEqual(workspaceModelStatus("video", { nodes: ["UNETLoader"] }), {});
  assert.equal(workspaceModelStatus("post", { nodes: [] }).modelSetup, undefined);
  const alternateVideo = "MiniMax/minimax_h3_fl2va_pruned_w6a8.safetensors";
  const audioVae = VIDEO_DEFAULTS.audioVae;
  const alternateVae = "MiniMax/minimax_h3_video_vae_int8_convrot.safetensors";
  const video = {
    nodes: loaders,
    models: ["H3/minimax_h3_ref2va_pruned_bf16.safetensors", alternateVideo, CHARACTER_SWAP_MODELS.model],
    textEncoders: ["qwen3vl_32b_minimax_h3_int8_convrot.safetensors"],
    vaes: [audioVae, alternateVae],
    audioVaes: [alternateVae],
  };
  assert.deepEqual(workspaceModelStatus("video", video).modelSetup.fileIds, ["h3-video-audio-vae"]);
  const readyVideo = workspaceModelStatus("video", { ...video, audioVaes: [audioVae] });
  assert.equal(readyVideo.modelSetup, null);
  assert.deepEqual(readyVideo.modelChoices.model, [alternateVideo]);
  const referenceOnly = { ...video, nodes: [...loaders, "MiniMaxH3ReferenceToVideo"], audioVaes: [audioVae], models: [], refModels: [video.models[0]] };
  assert.equal(workspaceModelStatus("video", referenceOnly).modelSetup, null);
  assert.deepEqual(workspaceModelStatus("video", { ...referenceOnly, nodes: loaders }).modelSetup.fileIds, ["h3-video-model"]);
  assert.deepEqual(readyVideo.modelChoices.vae, [alternateVae]);
  const plan = workspaceModelPlan("generation");
  const pack = {
    ...plan.pack,
    files: plan.pack.files.map((file) => ({ ...file, installed: file.id !== "krea2-model" })),
  };
  assert.equal(workspaceModelStatus("generation", {}, pack).modelSetup, null);
  pack.files[1].installed = false;
  assert.deepEqual(workspaceModelStatus("generation", {}, pack).modelSetup.fileIds, ["krea2-model", "krea2-official"]);
});
