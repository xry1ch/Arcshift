import { test } from "node:test";
import assert from "node:assert/strict";
import { QWEN_EDIT_MASK_CLASSES } from "../qwen-edit-mask.mjs";
import { buildQwenImageEditPrompt, MAX_QWEN_EDIT_REFERENCES, QWEN_EDIT_CLASSES, QWEN_EDIT_DEFAULTS } from "../qwen-image-edit.mjs";

const settings = { ...QWEN_EDIT_DEFAULTS, prompt: "Edit <image1> using <image2>", randomSeed: false, seed: 42 };
const asset = (digit) => ({ name: `arcshift-${String(digit).repeat(64)}.png`, width: 641, height: 481 });
const catalog = {
  nodes: QWEN_EDIT_CLASSES,
  models: [`Qwen\\${settings.model}`], textEncoders: [settings.textEncoder], vaes: [settings.vae],
  samplers: ["euler"], schedulers: ["simple"],
};

test("Qwen edits the source and passes each additional reference into its native ordered inputs", () => {
  const source = asset(0);
  for (const count of [0, MAX_QWEN_EDIT_REFERENCES]) {
    const references = Array.from({ length: count }, (_, index) => asset(index + 1));
    const { prompt: graph, seed } = buildQwenImageEditPrompt(settings, catalog, { source, references });
    const conditioning = graph.qwen_conditioning;
    assert.equal(seed, 42);
    assert.equal(graph["19:1"].inputs.unet_name, catalog.models[0]);
    assert.equal(graph["19:13"].inputs.type, "qwen_image");
    assert.equal(conditioning.class_type, "TextEncodeQwenImage21");
    assert.equal(conditioning.inputs.prompt, settings.prompt);
    assert.equal(conditioning.inputs.resolution, 1024);
    assert.deepEqual(conditioning.inputs.vae, ["19:4", 0]);
    const slots = Object.entries(conditioning.inputs).filter(([key]) => key.startsWith("images."));
    assert.deepEqual(slots.map(([key]) => key), Array.from({ length: count + 1 }, (_, index) => `images.image_${index + 1}`));
    assert.deepEqual(slots.map(([, [id]]) => graph[id].inputs.image), [source, ...references].map(({ name }) => name));
    assert.deepEqual(graph["2"].inputs, {
      model: ["qwen_cache", 0], positive: ["qwen_conditioning", 0], negative: ["qwen_conditioning", 1],
      latent_image: ["qwen_conditioning", 2], seed: 42, steps: 25, cfg: 1, sampler_name: "euler", scheduler: "simple", denoise: 1,
    });
    assert.deepEqual(graph["47"].inputs.images, ["3", 0]);
    assert.deepEqual(graph["69"].inputs.images, ["47", 0]);
  }
});

test("Qwen keeps the original size when requested and validates all image slots and dependencies", () => {
  const source = asset(0);
  const bf16 = "qwen_image_2.1_bf16.safetensors";
  const { prompt } = buildQwenImageEditPrompt({ ...settings, processingMP: 0 }, { ...catalog, models: [bf16] }, { source });
  assert.equal(prompt.qwen_conditioning.inputs.resolution, 0);
  assert.equal(prompt["19:1"].inputs.unet_name, bf16);
  assert.throws(() => buildQwenImageEditPrompt(settings, catalog, { source, references: Array(10).fill(source) }), /up to 9 reference images/);
  assert.throws(() => buildQwenImageEditPrompt(settings, catalog, { source, references: [{ ...source, name: "../image.png" }] }), /Upload a reference image 2/);
  assert.throws(() => buildQwenImageEditPrompt(settings, { ...catalog, nodes: catalog.nodes.filter((type) => type !== "TextEncodeQwenImage21") }, { source }), /TextEncodeQwenImage21/);
  assert.throws(() => buildQwenImageEditPrompt(settings, { ...catalog, models: [] }, { source }), /Base model/);
});

test("Qwen uses selected models and applies the sampler, LoRAs, prompt enhancement, cache and finish options", () => {
  const model = "qwen_image_2.1_bf16.safetensors";
  const textEncoder = "qwen3vl_8b_bf16.safetensors";
  const vae = `Qwen/${settings.vae}`;
  const lora = "Qwen/detail.safetensors", style = "Qwen/style.safetensors";
  const options = {
    ...settings, model, textEncoder, vae, steps: 30, sampler: "heun", scheduler: "normal", cfg: 3,
    negative: "blurred details", cacheDevice: "cpu", cacheDtype: "int8",
    loras: [
      { enabled: true, name: lora, strength: 0.75, strengthClip: 0.25 },
      { enabled: false, name: "unavailable.safetensors", strength: 1 },
      { enabled: true, name: style, strength: 0.5 },
    ],
    lmEnabled: true, finishEnabled: true,
  };
  const available = {
    ...catalog, models: [...catalog.models, model], textEncoders: [...catalog.textEncoders, textEncoder],
    vaes: [...catalog.vaes, vae], loras: [lora, style], samplers: ["euler", "heun"], schedulers: ["simple", "normal"],
    nodes: [...catalog.nodes, "LoraLoader", "> LMStudio", "ArcshiftPhotoFinish"],
  };
  const images = { source: asset(0), references: [asset(1)] };
  const { prompt: graph } = buildQwenImageEditPrompt(options, available, images);
  assert.equal(graph["19:1"].inputs.unet_name, model);
  assert.equal(graph["19:13"].inputs.clip_name, textEncoder);
  assert.equal(graph["19:4"].inputs.vae_name, vae);
  assert.deepEqual(graph.lora_1.inputs, { model: ["19:1", 0], clip: ["19:13", 0], lora_name: lora, strength_model: 0.75, strength_clip: 0.25 });
  assert.equal(graph.lora_2, undefined);
  assert.deepEqual(graph.lora_3.inputs, { model: ["lora_1", 0], clip: ["lora_1", 1], lora_name: style, strength_model: 0.5, strength_clip: 0.5 });
  assert.deepEqual(graph.qwen_cache.inputs, { model: ["lora_3", 0], device: "cpu", dtype: "int8" });
  assert.deepEqual(graph.qwen_conditioning.inputs.clip, ["lora_3", 1]);
  assert.deepEqual(graph.qwen_conditioning.inputs.prompt, ["36", 0]);
  assert.equal(graph["36"].inputs.prompt, settings.prompt);
  assert.match(graph["36"].inputs.system_message, /Preserve all literal image tags exactly/);
  assert.equal(graph.qwen_conditioning.inputs.negative_prompt, options.negative);
  assert.deepEqual([graph["2"].inputs.steps, graph["2"].inputs.sampler_name, graph["2"].inputs.scheduler, graph["2"].inputs.cfg], [30, "heun", "normal", 3]);
  assert.deepEqual(graph["48"].inputs.image, ["3", 0]);
  assert.deepEqual(graph["47"].inputs.images, ["48", 0]);
  const { prompt: masked } = buildQwenImageEditPrompt({ ...options, maskEnabled: true },
    { ...available, nodes: [...available.nodes, ...QWEN_EDIT_MASK_CLASSES] }, { ...images, mask: asset(2) });
  assert.deepEqual(masked.composite.inputs.source, ["48", 0]);
  assert.deepEqual(masked["47"].inputs.images, ["composite", 0]);
  assert.throws(() => buildQwenImageEditPrompt({ ...options, model: "unavailable.safetensors" }, available, images), /Base model/);
  assert.throws(() => buildQwenImageEditPrompt(options, { ...available, nodes: catalog.nodes }, images),
    (error) => ["LoraLoader", "LMStudio", "ArcshiftPhotoFinish"].every((name) => error.message.includes(name)));
});
