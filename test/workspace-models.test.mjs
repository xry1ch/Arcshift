import assert from "node:assert/strict";
import test from "node:test";
import { CHARACTER_SWAP_CLASSES, CHARACTER_SWAP_MODELS, characterSwapModels } from "../character-swap.mjs";
import { workspaceModelPlan, workspaceModelStatus } from "../workspace-models.mjs";

const loaders = ["UNETLoader", "CLIPLoader", "VAELoader", "LoraLoaderModelOnly"];
const krea = {
  nodes: loaders,
  models: ["KREA 2/Custom.safetensors", "krea2_turbo_fp8_scaled.safetensors"],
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
    models: ["KLEIN 9b/Custom.safetensors"],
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
  const video = { ...krea, audioVaes: [] };
  assert.deepEqual(workspaceModelStatus("video", video).modelSetup.fileIds, ["h3-video-audio-vae"]);
  const plan = workspaceModelPlan("generation");
  const pack = {
    ...plan.pack,
    files: plan.pack.files.map((file) => ({ ...file, installed: file.id !== "krea2-model" })),
  };
  assert.equal(workspaceModelStatus("generation", {}, pack).modelSetup, null);
  pack.files[1].installed = false;
  assert.deepEqual(workspaceModelStatus("generation", {}, pack).modelSetup.fileIds, ["krea2-model", "krea2-official"]);
});
