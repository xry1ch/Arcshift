import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PRUNA_DEFAULTS } from "../pruna.mjs";
import { createApp } from "../server.mjs";
import { createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

test("MiniMax H3 Image uses its native schedule and keeps edit references ordered", async () => {
  const checkpoint = "H3/minimax_h3_image_pruned_int8_convrot.safetensors", lora = "H3/Style.safetensors";
  const legacy = "H3/minimax_h3_fl2va_pruned_int8_convrot.safetensors";
  const turbo = "H3/10Eros_Max_8stepTurbo_v1.0_hybrid-int8_HQ.safetensors";
  const prunaModel = "p-h3-image_w4a8.safetensors";
  const refmodVae = "minimax_h3_video_vae_fp16.safetensors";
  const fixture = await mkdtemp(join(tmpdir(), "studio-pruna-test-"));
  const refmodUserDirectory = join(fixture, "mock-library", "refmods");
  const refmodFolders = ["E:/ComfyUI/models/refmods", refmodUserDirectory];
  const mock = createMockComfy({ pruna: {
    models: [PRUNA_DEFAULTS.model, checkpoint, legacy, turbo, prunaModel],
    loras: ["H3/p-h3-image_lora_bf16.safetensors", lora],
    textEncoders: [PRUNA_DEFAULTS.upsampler, "p-h3-image_text_encoder_int8_convrot.safetensors"],
    vaes: [PRUNA_DEFAULTS.vae, refmodVae, "p-h3-image_vae_int8_convrot.safetensors"],
    refmods: [{ name: "characters/hero", kind: "bundle" }, { name: "voice", kind: "audio" }],
    refmodFolders,
  } });
  mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
  const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, refmodUserDirectory });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  const json = async (path, data) => {
    const response = await fetch(origin + path, data && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    return { status: response.status, data: await response.json() };
  };
  const upload = (width, height) => fetch(origin + "/api/post-upload?kind=image", { method: "POST", headers: { "Content-Type": "image/png" }, body: makePng(width, height) }).then((response) => response.json());
  try {
    const { data: bootstrap } = await json("/api/bootstrap?panel=pruna");
    assert.deepEqual(bootstrap.defaults, PRUNA_DEFAULTS);
    const { data: video } = await json("/api/bootstrap?panel=video");
    assert.deepEqual(bootstrap.catalog.models, [PRUNA_DEFAULTS.model, checkpoint, ...video.catalog.models]);
    assert.ok(video.catalog.models.includes(legacy) && video.catalog.models.includes(turbo));
    assert.ok(!bootstrap.catalog.models.includes(prunaModel));
    assert.ok(!bootstrap.catalog.loras.some((name) => name.endsWith("p-h3-image_lora_bf16.safetensors")));
    assert.deepEqual(bootstrap.catalog.textEncoders, [PRUNA_DEFAULTS.textEncoder]);
    assert.deepEqual(bootstrap.catalog.upsamplers, [PRUNA_DEFAULTS.upsampler]);
    assert.deepEqual(bootstrap.catalog.vaes, [PRUNA_DEFAULTS.vae]);
    assert.deepEqual(bootstrap.catalog.refmods, ["characters/hero"]);
    assert.equal(bootstrap.catalog.refmodVae, refmodVae);
    const values = { ...PRUNA_DEFAULTS, panel: "pruna", prompt: "A quiet mountain lake", seed: 42, randomSeed: false };
    const textValues = { ...values, sampler: "er_sde", prunaMP: "16", source: "ignored" };
    const text = await json("/api/generate", textValues);
    assert.equal(text.status, 200, JSON.stringify(text.data));
    assert.equal(text.data.seed, 42);
    const t2i = mock.jobs.get(text.data.id).graph;
    assert.equal(t2i.pruna_model.inputs.unet_name, PRUNA_DEFAULTS.model);
    assert.ok(!Object.values(t2i).some((node) => node.class_type.includes("LoraLoader")));
    assert.deepEqual(t2i.pruna_guider.inputs, { model: ["pruna_model", 0], conditioning: ["pruna_conditioning", 0] });
    assert.deepEqual(t2i.pruna_conditioning, { class_type: "MiniMaxH3ImageConditioning", inputs: {
      clip: ["pruna_clip", 0], vae: ["pruna_vae", 0], prompt: values.prompt, width: 4096, height: 4096,
    } });
    assert.deepEqual(t2i.pruna_sigmas, { class_type: "BasicScheduler", inputs: { model: ["pruna_model", 0], scheduler: "simple", steps: 6, denoise: 1 } });
    assert.equal(t2i.pruna_prompt, undefined);
    assert.equal(t2i.pruna_sampler.inputs.sampler_name, "euler");
    assert.equal(t2i.pruna_empty_image, undefined);
    assert.ok(!Object.values(t2i).some((node) => node.class_type === "LoadImage"));
    assert.deepEqual(t2i["47"], { class_type: "ArcshiftImageApproval", inputs: { images: ["pruna_decode", 0] } });
    assert.deepEqual(t2i["69"].inputs, { images: ["47", 0], filename_prefix: "MiniMax-H3-Image" });
    for (const model of [legacy, turbo]) {
      const alternative = await json("/api/generate", { ...textValues, model });
      assert.equal(alternative.status, 200, JSON.stringify(alternative.data));
      const expected = structuredClone(t2i);
      expected.pruna_model.inputs.unet_name = model;
      assert.deepEqual(mock.jobs.get(alternative.data.id).graph, expected);
    }
    mock.jobs.get(text.data.id).status = "approval";
    const { data: review } = await json(`/api/jobs/${text.data.id}`);
    assert.equal(review.status, "approval");
    assert.equal(review.approval.images[0].type, "temp");
    assert.equal(review.sourceImage, undefined);
    assert.equal((await json("/api/decision", { id: text.data.id, requestId: review.approval.request_id, decision: "accept" })).status, 200);
    const { data: saved } = await json(`/api/jobs/${text.data.id}`);
    assert.equal(saved.status, "saved"); assert.equal(saved.images[0].media_type, "image");
    assert.equal(saved.sourceImage, undefined);

    const source = await upload(321, 481), reference = await upload(641, 321);
    const editValues = { ...values, model: checkpoint, mode: "edit", source: source.name, references: [reference.name], loras: [{ name: lora, enabled: true, strength: 0.7 }], refmod: "characters/hero", refmodStrength: 0.6 };
    const edit = await json("/api/generate", { ...editValues, sampler: "lcm", emptyImageReference: true, upsamplePrompt: true, references: [...Array(14).fill(reference.name), source.name] });
    assert.equal(edit.status, 200, JSON.stringify(edit.data));
    const graph = mock.jobs.get(edit.data.id).graph;
    assert.equal(graph.pruna_image_1.inputs.image, source.name);
    assert.equal(graph.pruna_image_2.inputs.image, reference.name);
    assert.equal(graph.pruna_image_16.inputs.image, source.name);
    assert.deepEqual(graph.pruna_conditioning.inputs["images.image_1"], ["pruna_image_1", 0]);
    assert.deepEqual(graph.pruna_conditioning.inputs.vae, ["pruna_vae", 0]);
    assert.equal(graph.pruna_empty_image, undefined);
    assert.deepEqual(graph.pruna_conditioning.inputs["images.image_2"], ["pruna_image_2", 0]);
    assert.deepEqual(graph.pruna_conditioning.inputs["images.image_16"], ["pruna_image_16", 0]);
    assert.deepEqual(graph.pruna_prompt.inputs["images.image2"], ["pruna_vision_2", 0]);
    assert.deepEqual(graph.pruna_prompt.inputs["images.image16"], ["pruna_vision_16", 0]);
    assert.equal(graph.pruna_prompt.inputs.max_length, 1536);
    assert.ok(graph.pruna_conditioning.inputs.width < graph.pruna_conditioning.inputs.height);
    assert.equal(graph.pruna_lora_1.class_type, "LoraLoaderModelOnly");
    assert.equal(graph.pruna_model.inputs.unet_name, checkpoint);
    assert.deepEqual(graph.pruna_guider.inputs.model, ["pruna_lora_1", 0]);
    assert.equal(graph.pruna_refmod.inputs.mod_1, "characters/hero");
    assert.equal(graph.pruna_refmod.inputs.strength_1, 0.6);
    assert.equal(graph.pruna_refmod.inputs.components_1, "Visual");
    assert.deepEqual(graph.pruna_refmod_apply.inputs.conditioning, ["pruna_conditioning", 0]);
    assert.deepEqual(graph.pruna_guider.inputs.conditioning, ["pruna_refmod_apply", 0]);
    assert.deepEqual(graph.pruna_sample.inputs.latent_image, ["pruna_conditioning", 1]);
    assert.equal(graph[69].class_type, "SaveImage");
    assert.deepEqual(graph["47"], t2i["47"]);
    assert.deepEqual(graph["69"].inputs.images, ["47", 0]);
    assert.equal(graph.pruna_sampler.inputs.sampler_name, "lcm");
    assert.deepEqual(graph.pruna_sigmas, { ...t2i.pruna_sigmas, inputs: { ...t2i.pruna_sigmas.inputs, model: ["pruna_lora_1", 0] } });
    mock.jobs.get(edit.data.id).status = "approval";
    const { data: editReview } = await json(`/api/jobs/${edit.data.id}`);
    assert.equal(editReview.status, "approval");
    const sourceUrl = `/api/image?filename=${source.name}&subfolder=&type=input`;
    assert.equal(editReview.sourceImage, sourceUrl);
    assert.equal((await json("/api/decision", { id: edit.data.id, requestId: editReview.approval.request_id, decision: "deny" })).status, 200);
    const { data: discarded } = await json(`/api/jobs/${edit.data.id}`);
    assert.equal(discarded.status, "discarded");
    assert.equal(discarded.images, undefined);
    assert.equal(discarded.sourceImage, undefined);

    const raw = await json("/api/generate", { ...editValues, refmodStrength: 0, upsamplePrompt: false, upsampler: "missing" });
    assert.equal(raw.status, 200);
    assert.equal(mock.jobs.get(raw.data.id).graph.pruna_prompt, undefined);
    assert.equal(mock.jobs.get(raw.data.id).graph.pruna_refmod, undefined);
    mock.jobs.get(raw.data.id).status = "saved";
    assert.equal((await json(`/api/jobs/${raw.data.id}`)).data.sourceImage, sourceUrl);
    assert.equal((await json("/api/generate", { ...values, refmod: "voice" })).status, 400);
    assert.equal((await json("/api/generate", { ...values, refmod: "characters/hero", refmodStrength: 1.1 })).status, 400);
    assert.equal((await json("/api/generate", { ...editValues, references: Array(16).fill(reference.name) })).status, 400);
    assert.equal((await json("/api/generate", { ...values, model: "../other.safetensors" })).status, 400);
    assert.equal((await json("/api/generate", { ...values, model: prunaModel })).status, 400);
    assert.equal((await json("/api/generate", { ...values, sampler: "dpmpp_2m" })).status, 400);

    const blank = await json("/api/generate", { ...values, prunaMP: "16", emptyImageReference: true });
    assert.equal(blank.status, 200, JSON.stringify(blank.data));
    const blankGraph = mock.jobs.get(blank.data.id).graph;
    assert.deepEqual(blankGraph.pruna_empty_image, { class_type: "EmptyImage", inputs: { width: 1024, height: 1024, batch_size: 1, color: 0 } });
    const { vae: _vae, ...textConditioning } = t2i.pruna_conditioning.inputs;
    assert.deepEqual(blankGraph.pruna_conditioning.inputs, { ...textConditioning, "images.image_1": ["pruna_empty_image", 0] });
    assert.deepEqual(blankGraph.pruna_decode, t2i.pruna_decode);

    const draft = { name: "Mi personaje", images: [source.name, ...Array(15).fill(reference.name)] };
    const wrongDirectory = await json("/api/pruna/refmods", draft);
    assert.equal(wrongDirectory.status, 409);
    assert.match(wrongDirectory.data.error, /User\/refmods/);
    refmodFolders.reverse();
    const create = await json("/api/pruna/refmods", draft);
    assert.equal(create.status, 200, JSON.stringify(create.data));
    const creation = mock.jobs.get(create.data.id);
    assert.equal(creation.graph.refmod_vae.inputs.vae_name, refmodVae);
    assert.deepEqual(creation.graph.refmod_extract.inputs["refs_image.ref_image_0"], ["refmod_photo_1", 0]);
    assert.deepEqual(creation.graph.refmod_extract.inputs["refs_image.ref_image_1"], ["refmod_photo_2", 0]);
    assert.deepEqual(creation.graph.refmod_extract.inputs["refs_image.ref_image_15"], ["refmod_photo_16", 0]);
    assert.equal(creation.graph.refmod_extract.inputs.max_tokens, 16384);
    assert.equal(creation.graph.refmod_extract.inputs.save, false);
    assert.match(creation.graph.refmod_save.inputs.subfolder, /^studio\/[a-f0-9-]{36}$/);
    creation.status = "saved";
    const completed = await json(`/api/jobs/${create.data.id}`);
    assert.equal(completed.data.status, "saved");
    assert.equal(completed.data.refmod, `${creation.graph.refmod_save.inputs.subfolder}/Mi personaje`);
    const selected = await json("/api/generate", { ...values, refmod: completed.data.refmod, refmodStrength: 1, emptyImageReference: true });
    assert.equal(selected.status, 200, JSON.stringify(selected.data));
    const refGraph = mock.jobs.get(selected.data.id).graph;
    assert.equal(refGraph.pruna_empty_image, undefined);
    assert.equal(refGraph.pruna_refmod_apply, undefined);
    assert.equal(refGraph.pruna_refmod_vae.inputs.vae_name, refmodVae);
    assert.deepEqual(refGraph.pruna_refmod_image, { class_type: "MiniMaxH3RefModInspect", inputs: {
      mods: ["pruna_refmod", 0], index: 0, preview: "stored", strength: 1, visual_preview: "first_frame", vae: ["pruna_refmod_vae", 0],
    } });
    assert.deepEqual(refGraph.pruna_conditioning.inputs["images.image_1"], ["pruna_refmod_image", 1]);
    assert.deepEqual(refGraph.pruna_conditioning.inputs.vae, ["pruna_vae", 0]);
    assert.deepEqual(refGraph.pruna_conditioning.inputs.prompt, ["pruna_refmod_prompt", 0]);
    assert.match(refGraph.pruna_refmod_prompt.inputs.string_a, /same subject as <Picture 1>/);
    assert.equal(refGraph.pruna_refmod_prompt.inputs.string_b, values.prompt);
    const disabled = await json("/api/generate", {
      ...values, prunaMP: "16", refmod: completed.data.refmod, refmodEnabled: false, emptyImageReference: true,
    });
    assert.equal(disabled.status, 200, JSON.stringify(disabled.data));
    assert.deepEqual(mock.jobs.get(disabled.data.id).graph, blankGraph);
    const weaker = await json("/api/generate", { ...values, refmod: completed.data.refmod, refmodEnabled: true, refmodStrength: 0.4 });
    assert.equal(weaker.status, 200, JSON.stringify(weaker.data));
    const weakGraph = mock.jobs.get(weaker.data.id).graph;
    assert.equal(weakGraph.pruna_refmod_image.inputs.preview, "compare_strength");
    assert.equal(weakGraph.pruna_refmod_image.inputs.strength, 0.4);
    assert.deepEqual(weakGraph.pruna_refmod_frame.inputs, { image: ["pruna_refmod_image", 1], batch_index: -1, length: 1 });
    assert.deepEqual(weakGraph.pruna_conditioning.inputs["images.image_1"], ["pruna_refmod_frame", 0]);
    assert.equal((await json("/api/pruna/refmods", { name: "../wrong", images: [source.name] })).status, 400);
    assert.equal((await json("/api/pruna/refmods", { name: "No photos", images: [] })).status, 400);
    assert.equal((await json("/api/pruna/refmods", { name: "Too many photos", images: Array(17).fill(source.name) })).status, 400);
  } finally {
    app.close(); app.closeAllConnections();
    for (const socket of mock.sockets) socket.destroy();
    mock.server.close(); mock.server.closeAllConnections();
    await rmdir(fixture);
  }
});
