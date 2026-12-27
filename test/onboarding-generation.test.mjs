import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { setupGenerationModels, setupHardware } from "../onboarding-generation.mjs";
import { CHARACTER_SWAP_PACK, EDIT_PACKS, GENERATION_PACKS, VIDEO_EDIT_PACK, VIDEO_PACKS, VIDEO_REFERENCE_PACK } from "../onboarding-model-sources.mjs";
import { setupGoalPacks, workspaceModelStatus } from "../workspace-models.mjs";
import { videoEditCatalog } from "../video-edit.mjs";
import { VIDEO_DEFAULTS } from "../video.mjs";

const temp = await realpath(tmpdir());
const modelFile = (pack, category) => GENERATION_PACKS.find(({ id }) => id === pack).files.find(({ folder }) => folder === category);
const detection = (packs, file) => packs.flatMap(({ files }) => files).find(({ id }) => id === file.id);

async function temporaryModels(t) {
  const directory = await mkdtemp(join(temp, "framefield-onboarding-models-"));
  t.after(async () => {
    const target = await realpath(directory);
    assert.equal(dirname(target), temp);
    await rm(target, { recursive: true, force: true });
  });
  return directory;
}

async function putFile(path) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "model fixture");
}

test("workspace plans share H3 and Krea and keep FL2VA separate from REF2VA", async () => {
  const packs = setupGoalPacks(["generation", "edit", "character", "video", "video-edit", "post"]);
  assert.equal(new Set(packs.map(({ id }) => id)).size, packs.length);
  assert.deepEqual(packs.find(({ id }) => id === "krea2").workspaces, ["generation", "i2i", "character"]);
  assert.deepEqual(packs.find(({ id }) => id === "h3-image").workspaces, ["h3-generation", "h3-edit"]);
  assert.deepEqual(setupGoalPacks(["post"])[0].files, []);
  const [video, reference, edit] = await setupGenerationModels(null, {
    models: [VIDEO_EDIT_PACK.files[0].filename], vaes: [], textEncoders: [],
  }, false, [VIDEO_PACKS[0], VIDEO_REFERENCE_PACK, VIDEO_EDIT_PACK]);
  assert.equal(video.files[0].location, null);
  assert.equal(reference.files[0].installed, true);
  assert.equal(edit.files[0].installed, true);
  assert.equal(edit.files.find(({ setting }) => setting === "vision").id, modelFile("krea2", "text_encoders").id);
  assert.equal(edit.files.find(({ setting }) => setting === "sam").folder, "checkpoints");
});

test("Video Edit checks all six model settings and distinguishes a local SAM file from a loaded checkpoint", async (t) => {
  const root = await temporaryModels(t);
  const sam = "Tracking/sam3.1_multiplex_fp16.safetensors";
  await putFile(join(root, "checkpoints", sam));
  const catalog = {
    models: ["H3/minimax_h3_ref2va_pruned_bf16.safetensors"],
    textEncoders: [VIDEO_DEFAULTS.textEncoder, "Vision/qwen3_vl_8b_int8.safetensors"],
    vaes: [VIDEO_DEFAULTS.vae, VIDEO_DEFAULTS.audioVae], checkpoints: [],
  };
  const [pack] = await setupGenerationModels(root, catalog, true, setupGoalPacks(["video-edit"]));
  assert.equal(pack.files.length, 6);
  assert.ok(pack.files.every((file) => file.location));
  assert.equal(pack.files.find(({ setting }) => setting === "vision").location, catalog.textEncoders[1]);
  assert.deepEqual(pack.files.filter((file) => file.needsRefresh).map((file) => file.location), [sam]);
  const status = () => workspaceModelStatus("video-edit", videoEditCatalog(
    ["UNETLoader", "CLIPLoader", "VAELoader", "CheckpointLoaderSimple"], catalog,
    (node) => node === "CheckpointLoaderSimple" ? catalog.checkpoints : [],
  ));
  assert.deepEqual(status().modelSetup.fileIds, ["sam3.1"]);
  catalog.checkpoints.push(sam);
  assert.equal(status().modelSetup, null);
  catalog.models = [VIDEO_PACKS[0].files[0].filename];
  assert.deepEqual(status().modelSetup.fileIds, ["h3-ref2va"]);
});

test("Video setup detects the installed H3 checkpoint and distinguishes video and audio VAEs", async (t) => {
  const directory = await temporaryModels(t);
  const models = join(directory, "models");
  const library = join(directory, "model-library");
  const [base, encoder, videoVae, audioVae] = VIDEO_PACKS[0].files;
  const installedModel = join("H3", base.filename);
  await putFile(join(library, "diffusion_models", installedModel));
  await putFile(join(library, "vae", VIDEO_DEFAULTS.audioVae));
  await symlink(library, models, process.platform === "win32" ? "junction" : "dir");
  const catalog = { textEncoders: [VIDEO_DEFAULTS.textEncoder] };
  const packs = await setupGenerationModels(models, catalog, false, VIDEO_PACKS);
  assert.equal(detection(packs, base).location, "H3/" + base.filename);
  assert.equal(encoder.id, modelFile("h3-image", "text_encoders").id);
  assert.equal(detection(packs, encoder).location, VIDEO_DEFAULTS.textEncoder);
  assert.equal(detection(packs, videoVae).installed, false);
  assert.equal(detection(packs, audioVae).location, VIDEO_DEFAULTS.audioVae);
  assert.equal(audioVae.setting, "audioVae");
});

test("the setup report reads the GPU and RAM from ComfyUI and disk space from the models volume", async (t) => {
  const directory = await temporaryModels(t);
  const report = await setupHardware({
    system: { ram_total: 64 * 1024 ** 3, cpu_name: "Fixture CPU" },
    devices: [
      { type: "cpu", name: "cpu", vram_total: 64 * 1024 ** 3 },
      { type: "cuda", name: "cuda:0 Fixture GPU : cudaMallocAsync", vram_total: 16 * 1024 ** 3 },
    ],
  }, join(directory, "models"));
  assert.equal(report.gpu, "Fixture GPU");
  assert.equal(report.vram, 16 * 1024 ** 3);
  assert.equal(report.ram, 64 * 1024 ** 3);
  assert.equal(report.cpu, "Fixture CPU");
  assert.ok(Number.isSafeInteger(report.disk) && report.disk >= 0);
});

test("Locate finds compatible models in the configured tree and ignores files behind linked directories", async (t) => {
  const directory = await temporaryModels(t);
  const models = join(directory, "models");
  const krea = modelFile("krea2", "diffusion_models");
  const official = GENERATION_PACKS.find(({ id }) => id === "krea2").files.find(({ id }) => id === "krea2-official");
  const h3 = modelFile("h3-image", "diffusion_models");
  const encoder = modelFile("h3-image", "text_encoders");
  const vae = modelFile("h3-image", "vae");
  await putFile(join(models, "unet", ...krea.filename.split(/[\\/]/)));
  await putFile(join(models, "diffusion_models", "KREA 2", official.filename));
  await putFile(join(models, "diffusion_models", "Native", basename(h3.filename)));
  const outside = join(directory, "outside-models");
  await putFile(join(outside, basename(vae.filename)));
  await mkdir(join(models, "vae"), { recursive: true });
  await symlink(outside, join(models, "vae", "linked"), process.platform === "win32" ? "junction" : "dir");
  const catalog = { textEncoders: ["Shared/" + basename(encoder.filename)], vaes: ["../" + basename(vae.filename)] };

  const initial = await setupGenerationModels(models, catalog);
  assert.equal(detection(initial, krea).installed, true);
  assert.equal(detection(initial, official).location, "KREA 2/" + official.filename);
  assert.equal(detection(initial, h3).installed, false);
  assert.equal(detection(initial, encoder).location, "Shared/" + basename(encoder.filename));
  assert.equal(detection(initial, vae).installed, false);

  const located = await setupGenerationModels(models, catalog, true);
  assert.equal(detection(located, h3).location, "Native/" + basename(h3.filename));
  assert.equal(detection(located, vae).installed, false);

  const release = await setupGenerationModels(undefined, { models: [official.sourceFilename] });
  assert.equal(detection(release, official).location, official.sourceFilename);
  assert.equal(detection(release, krea).installed, false);
});

test("Image Edit detects official Klein and shares H3 base files while Character Swap detects its own LoRA", async (t) => {
  const directory = await temporaryModels(t);
  const h3 = EDIT_PACKS.find(({ id }) => id === "h3-image");
  assert.equal(h3, GENERATION_PACKS.find(({ id }) => id === "h3-image"));
  const lora = CHARACTER_SWAP_PACK.files.find(({ folder }) => folder === "loras");
  assert.deepEqual(CHARACTER_SWAP_PACK.files.filter((file) => file !== lora), h3.files);
  const klein = EDIT_PACKS.find(({ id }) => id === "klein").files.find(({ id }) => id === "klein-model");
  const nestedKlein = "KLEIN 9b/" + klein.filename;
  await putFile(join(directory, "unet", ...nestedKlein.split("/")));

  const detected = await setupGenerationModels(directory, {}, false, EDIT_PACKS);
  assert.equal(detection(detected, klein).location, nestedKlein);
  assert.equal(detection(detected, lora), undefined);
  const swap = await setupGenerationModels(directory, {}, false, [CHARACTER_SWAP_PACK]);
  assert.equal(detection(swap, lora).installed, false);

  const installedLora = lora.filename.replaceAll("\\", "/");
  const nestedLora = "Custom/" + basename(installedLora);
  const ready = await setupGenerationModels(directory, { loras: [nestedLora, installedLora] }, false, [CHARACTER_SWAP_PACK]);
  assert.equal(detection(ready, lora).location, installedLora);

  await putFile(join(directory, "loras", basename(installedLora)));
  const alternative = await setupGenerationModels(directory, {}, false, [CHARACTER_SWAP_PACK]);
  assert.equal(detection(alternative, lora).location, basename(installedLora));

  const h3Model = h3.files.find(({ folder }) => folder === "diffusion_models");
  const variant = "MiniMax/minimax_h3_image_pruned_bf16.safetensors";
  const [capable, fixedSwap] = await setupGenerationModels(directory, { models: [variant] }, false, [h3, CHARACTER_SWAP_PACK]);
  assert.equal(detection([capable], h3Model).location, variant);
  assert.equal(detection([fixedSwap], h3Model).installed, false);
});

test("Qwen Image Edit setup reuses compatible checkpoints, encoders and VAEs by loader role", async (t) => {
  const directory = await temporaryModels(t);
  const qwen = EDIT_PACKS.find(({ id }) => id === "qwen-image-2.1");
  const [model, encoder, vae] = qwen.files;
  await putFile(join(directory, "clip", encoder.filename));
  await putFile(join(directory, "vae", vae.filename));
  const incompatible = [
    "qwen_image_2.1_turbo_int8_convrot.safetensors",
    "Qwen/studio-checkpoint.safetensors",
    `Qwen/${vae.filename}`,
    "Qwen/qwen-image-2.1-step90000-Q5_K_M.gguf",
  ];
  for (const name of incompatible) await putFile(join(directory, "diffusion_models", ...name.split("/")));

  const [detected] = await setupGenerationModels(directory, { models: incompatible }, true, [qwen]);
  assert.deepEqual(detected.files.map(({ location }) => location), [null, encoder.filename, vae.filename]);

  const nested = "Qwen/qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors";
  const [online] = await setupGenerationModels(directory, { models: [...incompatible, nested.replaceAll("/", "\\")] }, false, [qwen]);
  assert.deepEqual(online.files.map(({ location }) => location), [nested, encoder.filename, vae.filename]);
  await putFile(join(directory, "diffusion_models", ...nested.split("/")));
  const [located] = await setupGenerationModels(directory, {}, true, [qwen]);
  assert.deepEqual(located.files.map(({ location }) => location), [nested, encoder.filename, vae.filename]);

  const bf16 = "qwen_image_2.1_bf16.safetensors";
  await putFile(join(directory, "diffusion_models", bf16));
  const [known] = await setupGenerationModels(directory, { models: [nested] }, false, [qwen]);
  assert.equal(known.files[0].location, bf16);
  assert.equal(known.files[0].installed, false);

  const [official] = await setupGenerationModels(directory, { models: [nested, model.filename] }, false, [qwen]);
  assert.equal(official.files[0].location, model.filename);
  assert.equal(official.files[0].installed, true);
});
