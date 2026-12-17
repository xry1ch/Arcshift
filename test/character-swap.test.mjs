import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CHARACTER_SWAP_DEFAULTS, CHARACTER_SWAP_MODELS } from "../character-swap.mjs";
import { createCharacterSwapStore } from "../character-swap-store.mjs";
import { pngAsset } from "../images.mjs";
import { createApp } from "../server.mjs";
import { createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const workflowModels = {
  model: "minimax_h3_image_pruned_w4a8.safetensors",
  textEncoder: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
  vae: "minimax_h3_image_vae_fp16.safetensors",
  upsampler: "p-h3-image_prompt_upsampler_w4a8.safetensors",
  lora: "H3 I\\minimax_h3_image_character_swap_multiple_by_color_fro_v0.1.safetensors",
};

test("Character Swap queues a mosaic or individual identity photos with MiniMax H3 and the template LoRA", async () => {
  const parent = await realpath(tmpdir());
  const temporary = await mkdtemp(join(parent, "studio-character-swap-"));
  const [detailLora, styleLora] = ["H3 I\\detail.safetensors", "H3 I\\style.safetensors"];
  const loras = [detailLora, styleLora];
  const { upsampler, ...requiredModels } = workflowModels;
  const textEncoders = [requiredModels.textEncoder];
  const mock = createMockComfy({ pruna: {
    models: [workflowModels.model], textEncoders,
    vaes: [workflowModels.vae], loras,
  } });
  mock.server.listen(0, "127.0.0.1");
  await once(mock.server, "listening");
  const app = createApp({ comfyUrl: "http://127.0.0.1:" + mock.server.address().port, characterSwapDirectory: temporary });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const origin = "http://127.0.0.1:" + app.address().port;
  const json = async (path, values) => {
    const response = await fetch(origin + path, values && {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values),
    });
    return { status: response.status, data: await response.json() };
  };
  const upload = async (width, height) => {
    const response = await fetch(origin + "/api/upload?panel=character-swap", {
      method: "POST", headers: { "Content-Type": "image/png" }, body: makePng(width, height),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const generate = (settings) => json("/api/generate", { panel: "character-swap", ...settings });
  const libraryPath = "/api/character-swap/profiles";
  const bootstrapPath = "/api/bootstrap?panel=character-swap";

  try {
    assert.deepEqual(CHARACTER_SWAP_MODELS, workflowModels);
    assert.deepEqual((await json(libraryPath)).data, { profiles: [] });
    const identity = [makePng(65, 81), makePng(81, 65)];
    const store = createCharacterSwapStore(temporary);
    const { profiles: [existing] } = await store.update({
      action: "create", profile: { name: "Existing Character", images: identity.map((photo) => ({ data: "data:image/png;base64," + photo.toString("base64") })) },
    });
    const { mosaic } = await store.resolve(existing.id);
    const mosaicAsset = pngAsset(mosaic, 1);
    assert.deepEqual([mosaicAsset.width, mosaicAsset.height], [146, 81]);
    assert.deepEqual((await json(libraryPath)).data, { profiles: [existing] });
    assert.equal((await json("/api/character-swap/prepare", { id: existing.id })).status, 404);
    for (const [index, image] of existing.images.entries()) {
      const response = await fetch(origin + image.url);
      assert.equal(response.headers.get("content-type"), "image/png");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), identity[index]);
    }

    const pose = await upload(963, 1443);
    const scene = await upload(257, 129);
    const identityPhotoIds = existing.images.map(({ id }) => id);
    const values = { characterProfileId: existing.id, identityPhotoIds, source: pose.name, references: [scene.name], seed: 414, randomSeed: false };
    const { data: missing } = await json(bootstrapPath);
    assert.equal(missing.catalog.characterSwapModels, undefined);
    assert.match(missing.catalog.characterSwapError, /character_swap_multiple_by_color/);
    const blocked = await generate(values);
    assert.equal(blocked.status, 400, JSON.stringify(blocked.data));
    assert.match(blocked.data.error, /character_swap_multiple_by_color/);
    assert.equal(mock.jobs.size, 0);

    const rootLora = workflowModels.lora.split(/[\\/]/).at(-1);
    loras.push(rootLora);
    const { data: relocated } = await json(bootstrapPath);
    assert.equal(relocated.catalog.characterSwapModels.lora, rootLora);
    loras.push(workflowModels.lora);
    const { data: bootstrap } = await json(bootstrapPath);
    assert.deepEqual(bootstrap.defaults, CHARACTER_SWAP_DEFAULTS);
    assert.equal(bootstrap.defaults.prunaMP, "16");
    assert.equal(bootstrap.defaults.upsamplePrompt, false);
    assert.deepEqual(bootstrap.catalog.characterSwapModels, requiredModels);
    assert.ok(bootstrap.catalog.loras.includes(workflowModels.lora));
    assert.ok(bootstrap.catalog.loraChoices.includes(detailLora));
    assert.ok(!bootstrap.catalog.loraChoices.includes(workflowModels.lora));
    assert.ok(!bootstrap.catalog.loraChoices.includes(rootLora));
    assert.match(bootstrap.catalog.characterSwapUpsamplerError, /upsampler/i);
    assert.equal(bootstrap.connectionError, null);
    for (const incomplete of [
      { characterProfileId: undefined }, { source: undefined }, { references: Array(5).fill(scene.name) },
      { source: "../pose.png" }, { prunaMP: "6" }, { loras: null }, { identityMode: "unknown" },
      { loras: Array(64).fill({ name: detailLora, enabled: true, strength: 1 }) },
      { loras: [{ name: "unknown.safetensors", enabled: true, strength: 1 }] },
    ]) assert.equal((await generate({ ...values, ...incomplete })).status, 400);
    assert.equal((await generate({ ...values, source: "workflow-studio-" + "0".repeat(64) + ".png" })).status, 404);
    assert.equal((await generate({ ...values, identityPhotoIds: [...identityPhotoIds].reverse() })).status, 409);
    const expandUnavailable = await generate({ ...values, upsamplePrompt: true });
    assert.equal(expandUnavailable.status, 400, JSON.stringify(expandUnavailable.data));
    assert.match(expandUnavailable.data.error, /upsampler/i);
    assert.equal(mock.jobs.size, 0);

    const submitted = await generate({ ...values, prompt: "Keep the jacket navy.", steps: 3 });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
    assert.equal(submitted.data.seed, 414);
    assert.equal(submitted.data.panel, "character-swap");
    const { id } = submitted.data;
    const job = mock.jobs.get(id);
    const { graph } = job;
    assert.equal(graph.pruna_conditioning.class_type, "MiniMaxH3ImageConditioning");
    const conditioning = graph.pruna_conditioning.inputs;
    const filenames = [pose.name, mosaicAsset.name, scene.name];
    assert.equal(Object.values(graph).filter((node) => node.class_type === "LoadImage").length, filenames.length);
    assert.deepEqual(mock.uploads.get(mosaicAsset.name), mosaic);
    const videoIdentity = { characterProfileId: existing.id, identityPhotoIds, identityMode: "mosaic" };
    assert.deepEqual(await json("/api/video/character", videoIdentity), {
      status: 200, data: { references: [{ kind: "image", name: mosaicAsset.name }] },
    });
    assert.ok(identity.every((photo) => !mock.uploads.has(pngAsset(photo, 1).name)), "The separate identity photos stay in the profile gallery");
    assert.equal(graph.pruna_prompt, undefined);
    assert.equal(graph.pruna_upsampler, undefined);
    assert.equal(Object.keys(graph).some((key) => key.startsWith("pruna_vision_")), false);
    for (const [index, filename] of filenames.entries()) {
      const picture = index + 1;
      const load = "pruna_image_" + picture;
      assert.deepEqual(graph[load].inputs, { image: filename });
      assert.deepEqual(conditioning["images.image_" + picture], [load, 0]);
    }
    assert.match(conditioning.prompt, /complete outfit and accessories from <Picture 1>, except for the specific changes requested below/);
    assert.match(conditioning.prompt, /Use <Picture 2> only for the person's identity/);
    assert.match(conditioning.prompt, /Use <Picture 3> only for the clothing, objects or details they are provided to change/);
    assert.match(conditioning.prompt, /Apply these requested changes first: Keep the jacket navy\.$/);
    assert.equal(conditioning["images.image_4"], undefined);
    assert.deepEqual([conditioning.width, conditioning.height], [3360, 5024]);
    assert.equal(graph.pruna_model.inputs.unet_name, workflowModels.model);
    assert.equal(graph.pruna_clip.inputs.clip_name, workflowModels.textEncoder);
    assert.equal(graph.pruna_vae.inputs.vae_name, workflowModels.vae);
    assert.deepEqual(graph.pruna_lora_1, {
      class_type: "LoraLoaderModelOnly",
      inputs: { model: ["pruna_model", 0], lora_name: workflowModels.lora, strength_model: 1 },
    });
    assert.deepEqual(graph.pruna_guider.inputs, { model: ["pruna_lora_1", 0], conditioning: ["pruna_conditioning", 0] });
    assert.deepEqual(graph.pruna_sampler.inputs, { sampler_name: "lcm" });
    assert.deepEqual(graph.pruna_sigmas, {
      class_type: "BasicScheduler",
      inputs: { model: ["pruna_lora_1", 0], scheduler: "simple", steps: 6, denoise: 1 },
    });
    assert.deepEqual(graph.pruna_sample.inputs.latent_image, ["pruna_conditioning", 1]);
    assert.deepEqual(graph["69"].inputs, { images: ["47", 0], filename_prefix: "Character-Swap" });

    textEncoders.push(upsampler);
    const next = await generate({ ...values, references: [], prunaMP: "4", upsamplePrompt: true, autoApprove: true });
    assert.equal(next.status, 200, JSON.stringify(next.data));
    assert.equal(next.data.autoApprove, true);
    assert.equal((await json("/api/jobs/" + next.data.id)).data.status, "queued");
    const { graph: noExtras } = mock.jobs.get(next.data.id);
    assert.equal(noExtras.pruna_upsampler.inputs.clip_name, upsampler);
    assert.equal(noExtras.pruna_prompt.class_type, "TextGenerateV2");
    assert.equal(noExtras.pruna_prompt.inputs.max_length, 512);
    assert.deepEqual(noExtras.pruna_image_1.inputs, { image: pose.name });
    const { width, height } = noExtras.pruna_vision_1.inputs;
    assert.deepEqual([width, height], [627, 940]);
    assert.deepEqual(noExtras.pruna_prompt.inputs.clip, ["pruna_upsampler", 0]);
    assert.deepEqual(noExtras.pruna_conditioning.inputs.prompt, ["pruna_prompt", 0]);
    assert.match(noExtras.pruna_prompt.inputs.prompt, /^<Picture 1>\n<Picture 2>\nAspect ratio: /);
    assert.match(noExtras.pruna_prompt.inputs.prompt, /Describe the clothes and accessories that are visible in <Picture 1> in concrete visual terms/);
    for (const picture of [1, 2]) {
      assert.deepEqual(noExtras["pruna_vision_" + picture].inputs.image, ["pruna_image_" + picture, 0]);
      assert.deepEqual(noExtras.pruna_prompt.inputs["images.image" + picture], ["pruna_vision_" + picture, 0]);
    }
    assert.equal(noExtras.pruna_image_3, undefined);
    assert.equal(noExtras.pruna_image_2.inputs.image, mosaicAsset.name);
    assert.deepEqual([noExtras.pruna_conditioning.inputs.width, noExtras.pruna_conditioning.inputs.height], [1664, 2496]);
    assert.deepEqual(noExtras.pruna_conditioning.inputs["images.image_2"], ["pruna_image_2", 0]);
    assert.deepEqual(noExtras.pruna_sigmas, graph.pruna_sigmas);

    job.status = "approval";
    const { data: pending } = await json("/api/jobs/" + id);
    assert.equal(pending.status, "approval");
    assert.equal(pending.panel, "character-swap");
    assert.ok(pending.sourceImage.includes(pose.name));
    assert.equal((await json("/api/decision", { id, requestId: pending.approval.request_id, decision: "accept" })).status, 200);
    const { data: saved } = await json("/api/jobs/" + id);
    assert.equal(saved.status, "saved");
    assert.equal(saved.panel, "character-swap");
    assert.equal(saved.images[0].type, "output");
    assert.equal(saved.sourceImage, pending.sourceImage);
    const { data: running } = await json("/api/jobs/" + next.data.id);
    assert.equal(running.status, "running");
    assert.equal(running.panel, "character-swap");

    const withReference = await generate({ ...values, upsamplePrompt: true, prompt: "Use the jacket in <Picture 3>.", loras: [
      { name: rootLora.toUpperCase(), enabled: true, strength: 0.5 },
      { name: detailLora, enabled: true, strength: 0.75 },
      { name: styleLora, enabled: false, strength: 1 },
      { name: styleLora, enabled: true, strength: -0.5 },
    ] });
    assert.equal(withReference.status, 200);
    const expanded = mock.jobs.get(withReference.data.id).graph;
    assert.deepEqual(expanded.pruna_prompt.inputs["images.image3"], ["pruna_vision_3", 0]);
    assert.deepEqual(expanded.pruna_conditioning.inputs["images.image_3"], ["pruna_image_3", 0]);
    assert.deepEqual(expanded.pruna_image_3.inputs, { image: scene.name });
    assert.match(expanded.pruna_prompt.inputs.prompt, /Use the jacket in <Picture 3>\./);
    assert.deepEqual(expanded.pruna_lora_1, graph.pruna_lora_1);
    assert.deepEqual(expanded.pruna_lora_2.inputs, { model: ["pruna_lora_1", 0], lora_name: detailLora, strength_model: 0.75 });
    assert.equal(expanded.pruna_lora_3, undefined);
    assert.deepEqual(expanded.pruna_lora_4.inputs, { model: ["pruna_lora_2", 0], lora_name: styleLora, strength_model: -0.5 });
    assert.deepEqual(expanded.pruna_guider.inputs.model, ["pruna_lora_4", 0]);
    assert.deepEqual(expanded.pruna_sigmas.inputs.model, ["pruna_lora_4", 0]);

    const updated = await json(libraryPath, { action: "edit", id: existing.id, revision: existing.revision,
      profile: { name: existing.name, identityMode: "individual" } });
    assert.equal(updated.status, 200);
    assert.equal((await generate({ ...values, identityMode: "mosaic" })).status, 409);
    const uploadsBefore = mock.calls.filter(({ path }) => path === "/upload/image").length;
    const separate = await generate({ ...values, identityMode: "individual", upsamplePrompt: true });
    assert.equal(separate.status, 200, JSON.stringify(separate.data));
    assert.equal(mock.calls.filter(({ path }) => path === "/upload/image").length - uploadsBefore, identity.length);
    const { graph: separateGraph } = mock.jobs.get(separate.data.id);
    const photoNames = identity.map((photo) => pngAsset(photo, 1).name);
    assert.equal((await json("/api/video/character", videoIdentity)).status, 409);
    assert.deepEqual(await json("/api/video/character", { ...videoIdentity, identityMode: "individual" }), {
      status: 200, data: { references: photoNames.map(name => ({ kind: "image", name })) },
    });
    for (const [index, filename] of [pose.name, ...photoNames, scene.name].entries()) {
      const picture = index + 1;
      const load = "pruna_image_" + picture;
      assert.deepEqual(separateGraph[load].inputs, { image: filename });
      assert.deepEqual(separateGraph.pruna_conditioning.inputs["images.image_" + picture], [load, 0]);
      assert.deepEqual(separateGraph.pruna_prompt.inputs["images.image" + picture], [`pruna_vision_${picture}`, 0]);
    }
    assert.match(separateGraph.pruna_prompt.inputs.prompt, /Use <Picture 2>, <Picture 3> only for the person's identity/);
    assert.match(separateGraph.pruna_prompt.inputs.prompt, /Use <Picture 4> only for the clothing/);
    assert.ok(photoNames.every((name, index) => mock.uploads.get(name).equals(identity[index])));
  } finally {
    for (const server of [app, mock.server]) { server.close(); server.closeAllConnections(); }
    for (const socket of mock.sockets) socket.destroy();
    const target = await realpath(temporary);
    assert.equal(dirname(target), parent);
    await rm(target, { recursive: true, force: true });
  }
});
