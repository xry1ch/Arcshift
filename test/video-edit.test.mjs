import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../server.mjs";
import { buildTrackPreview, buildVideoEdit, shorterVideoEdit, videoEditCatalog, videoEditDefaults } from "../video-edit.mjs";
import { trackVideoTime } from "../video.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { workspaceNodeClasses } from "../workspace-nodes.mjs";
import { createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";
import { trackingProgress } from "../public/video-edit.js";

test("tracking estimates only the current pass from real frame updates", () => {
  const scan = {};
  const frame = (step, now) => trackingProgress({ node: "track", step, steps: 360 }, scan, now);
  assert.match(trackingProgress({ node: "sam" }, scan, 0).message, /Loading SAM/);
  assert.equal(frame(90, 30000).percent, 25);
  assert.match(frame(180, 40000).message, /180\/360 frames .*50% .*~20s/);
  assert.doesNotMatch(frame(360, 60000).message, /left/);
  const preview = trackingProgress({ node: "track_preview" }, scan, 61000);
  assert.equal(preview.percent, undefined);
  assert.match(preview.message, /Building preview/);
});

const files = {
  models: ["H3\\minimaxH3_ref2vaINT8Pruned.safetensors", "minimax_h3_fl2va.safetensors"],
  textEncoders: ["qwen3vl_8b_int8_convrot.safetensors", "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"],
  vaes: ["minimax_h3_video_vae_fp16.safetensors", "minimax_h3_audio_vae_fp32.safetensors"],
};
const nodes = [...workspaceNodeClasses("video-edit"), "LoadImage"];
const catalog = videoEditCatalog(nodes, files, (name, field) => name === "CheckpointLoaderSimple" ? ["sam3.1_multiplex_fp16.safetensors"]
  : name === "ArcshiftH3EditComposite" ? field === "protect_faces" ? ["OFF", "ON"] : ["OFF", "HIGH", "ULTRA"]
  : name === "LoraLoaderModelOnly" ? ["motion.safetensors", "minimax_h3_DMAD_4step.safetensors"] : []);
const input = { ...videoEditDefaults(catalog), characterProfileId: "one", randomSeed: false, start: 1.5 };
const source = { name: "source.mp4" }, picture = { name: "one.png" };
function build(settings, pictures = [picture]) {
  const { prompt } = buildVideoEdit({ ...input, ...settings }, catalog, source, pictures);
  for (const [id, node] of Object.entries(prompt)) {
    for (const value of Object.values(node.inputs)) if (Array.isArray(value)) assert.ok(prompt[value[0]], id + " points to " + value[0]);
  }
  return prompt;
}

test("Video Edit selects REF2VA, handles silent audio and waits for review before final save", () => {
  const g = build({});
  assert.equal(g.model.inputs.unet_name, files.models[0]);
  assert.equal(g.plan.inputs.steps, 20);
  assert.equal(g.speed, undefined);
  assert.equal(g.source.inputs.skip_first_frames, 36);
  assert.equal(g.source.inputs.frame_load_cap, 144);
  assert.equal(g.soundtrack.class_type, "H3SoundtrackOrSilence");
  assert.equal(g.assemble.inputs.audio_source, "source");
  assert.equal(g.assemble.inputs.copy_to_output, false);
  assert.equal(g["47"].class_type, "ArcshiftVideoApproval");
  assert.deepEqual(g["69"].inputs.video, ["47", 0]);
  assert.notEqual(g.chain.inputs.run_name, build({ margin: 20 }).chain.inputs.run_name);
  assert.throws(() => build({ model: files.models[1] }), /not available/);
  assert.throws(() => build({ seed: 2 ** 32 }), /Seed/);
  assert.throws(() => build({ duration: 0 }), /Duration/);
});

test("Edit segments default to 15 seconds and reuse the H3 memory controls and visual descriptions", () => {
  const g = build({});
  assert.equal(g.plan.inputs.clip_seconds, 15);
  assert.equal(build({ segmentSeconds: undefined }).plan.inputs.clip_seconds, 15);
  for (const segmentSeconds of [6, 8, 10, 12, 15]) assert.equal(build({ segmentSeconds }).plan.inputs.clip_seconds, segmentSeconds);
  assert.throws(() => build({ segmentSeconds: 30 }), /Segment length/);
  for (const node of [g.describe, g.describe_shots]) {
    assert.equal(node.class_type, "ArcshiftEditDescribe");
    assert.equal(node.inputs.model_name, input.vision);
  }
  assert.deepEqual(g.reference.inputs.clip, ["h3_encoder_headroom", 0]);
  assert.deepEqual(g.h3_unload_encoder.inputs.conditioning, ["context", 0]);
  assert.deepEqual(g.guider.inputs.conditioning, ["h3_unload_encoder", 0]);
  assert.deepEqual(g.guider.inputs.model, ["h3_headroom", 0]);
  assert.deepEqual(g.decode.inputs.samples, ["h3_unload_model", 0]);
  assert.deepEqual(g.decode_audio.inputs.samples, ["h3_unload_model", 1]);
});

test("VRAM retries shorten actual H3 windows, preserve inputs and never reuse incompatible checkpoints", () => {
  const failure = { node_id: "end.0.0.sample", exception_type: "torch.OutOfMemoryError" };
  let g = build({ duration: 12.375, randomSeed: true, mode: "change", target: "shirt", objectTracks: [1],
    signature: "c".repeat(64), loras: [{name: catalog.loras[0], enabled: true, strength: 0.6}] });
  assert.equal(shorterVideoEdit(g, { exception_message: "invalid shape" }), undefined);
  for (const node_id of ["track", "end.0.0.edit_segment", "composite"]) {
    assert.equal(shorterVideoEdit(g, { ...failure, node_id }), undefined);
  }
  assert.equal(shorterVideoEdit(g, { ...failure, exception_message: "DefaultCPUAllocator" }), undefined);
  for (const next of [12, 10, 8, 6]) {
    const retry = shorterVideoEdit(g, failure);
    assert.equal(retry.plan.inputs.clip_seconds, next);
    assert.notEqual(retry.chain.inputs.run_name, g.chain.inputs.run_name);
    assert.notEqual(retry.chain.inputs.generation_fingerprint, g.chain.inputs.generation_fingerprint);
    assert.equal(retry.plan.inputs.seed, g.plan.inputs.seed);
    for (const id of ["track", "tracks", "h3_loras", "source", "h3_sparse", "edit_segment", "composite", "47", "69"]) assert.deepEqual(retry[id], g[id]);
    g = retry;
  }
  assert.equal(shorterVideoEdit(g, failure), undefined);
  assert.equal(shorterVideoEdit(build({duration: 7}), failure).plan.inputs.clip_seconds, 6);
  assert.equal(shorterVideoEdit(build({duration: 5}), failure), undefined);
});

test("Video Edit totals repeated phases from recursive H3 nodes and stops at review", () => {
  const state = {};
  const tick = (t, node, type = "executing") => trackVideoTime(state, type, { node, value: 1 }, t, true);
  tick(0, null, "execution_start");
  tick(4, "describe_2"); tick(8, "track"); tick(11, "sample"); tick(17, "sample", "progress");
  tick(25, "end.0.0.describe_shots"); tick(29, "end.0.0.sample"); tick(35, "end.0.0.sample", "progress");
  tick(42, "end.0.0.edit_segment"); tick(43, "assemble"); tick(44, "composite"); tick(45, "47"); tick(2000, "69");
  assert.deepEqual(state.phases, { Setup: 4, Descriptions: 8, Tracking: 3, "H3 startup + step 1": 12, "Remaining steps": 15, Assembly: 3 });
});

test("Video Edit tracks and edits the same range, including the full length of longer videos", () => {
  const all = build({ start: 0, duration: 66 }).source.inputs;
  assert.equal(all.skip_first_frames, 0);
  assert.equal(all.frame_load_cap, 66 * 24);
  const range = { start: 1.02, duration: 3.02 };
  const selected = build(range).source.inputs;
  assert.deepEqual(selected, buildTrackPreview({ ...input, ...range }, catalog, source).prompt.source.inputs);
  assert.equal(selected.skip_first_frames, 24);
  assert.equal(selected.skip_first_frames + selected.frame_load_cap, 97);
});

test("Tracking speed changes SAM detection frequency without dropping frames", () => {
  assert.equal(input.trackingSpeed, "balanced");
  const keys = new Set();
  for (const [trackingSpeed, interval] of Object.entries({ fast: 8, balanced: 4, quality: 2, maximum: 1 })) {
    const g = build({ trackingSpeed });
    assert.equal(g.track.class_type, "ArcshiftEditTracker");
    assert.equal(g.track.inputs.detect_interval, interval);
    assert.deepEqual(g.track, buildTrackPreview({ ...input, trackingSpeed }, catalog, source).prompt.track);
    assert.deepEqual(g.track.inputs.images, ["tracking_size", 0]);
    assert.equal(g.source.inputs.select_every_nth, 1);
    assert.deepEqual(g.tracks.inputs, { tracks: ["track", 0], start: ["offset", 1], length: ["clip", 6] });
    assert.deepEqual(g.area.inputs.track_data, ["tracks", 0]);
    assert.equal(g.mask.class_type, "ArcshiftEditMask");
    keys.add(g.track.inputs.cache_key);
  }
  assert.equal(keys.size, 4);
  assert.throws(() => build({ trackingSpeed: "invalid" }), /Tracking speed/);
});

test("Video Edit reuses only matching tracking results across previews, H3 segments and renders", () => {
  const key = (settings, video = source, options = catalog) =>
    buildTrackPreview({ ...input, ...settings }, options, video).prompt.track.inputs.cache_key;
  const first = key({});
  const render = build({ seed: 7, prompt: "Daylight", resolution: "736p", margin: 0, characterProfileId: "two",
    loras: [{ name: catalog.loras[0], enabled: true, strength: 0.6 }] }, [{ name: "two.png" }]);
  assert.equal(render.track.inputs.cache_key, first);
  for (const change of [{ start: 2 }, { duration: 2 }, { mode: "change", target: "bag" }, { trackingRevision: "force" }]) {
    assert.notEqual(key(change), first);
  }
  assert.notEqual(key({}, { name: "other.mp4" }), first);
  assert.notEqual(key({ sam: "other" }, source, { ...catalog, choices: { ...catalog.choices, sam: ["other"] } }), first);
  const paint = { mode: "remove", target: "hat", initialMask: "hat.png" };
  assert.notEqual(key(paint), key({ ...paint, initialMask: "hat-2.png" }));
  assert.equal(key(paint), key({ ...paint, trackingSpeed: "fast", target: "cap" }));
  assert.equal(build(paint).track.inputs.detect_interval, 1);
  assert.equal(build(paint).track.inputs.cache_key, key(paint));
});

test("Video Edit shares the H3 LoRA loader and can switch between sparse and dense attention", () => {
  const loras = catalog.loras.map((name, i) => ({ name, strength: i ? 0.6 : -0.5, enabled: true }));
  const g = build({ loras, sparseRatio: 0.7 });
  assert.equal(g.h3_sparse.inputs.sparsity_ratio, 0.7);
  assert.deepEqual(g.h3_loras.inputs.model, ["h3_sparse", 0]);
  assert.deepEqual(JSON.parse(g.h3_loras.inputs.stack_data).map(l => [l.lora, l.str]), loras.map(l => [l.name, l.strength]));
  assert.deepEqual(g.h3_lora_fix.inputs.model, ["h3_loras", 0]);
  assert.deepEqual(g.shift.inputs.model, ["h3_lora_fix", 0]);
  assert.equal(g.plan.inputs.steps, 20);
  const dense = build({ loras: loras.map(l => ({ ...l, enabled: false })), sparseRatio: 0 });
  assert.equal(dense.h3_sparse, undefined);
  assert.equal(dense.h3_loras, undefined);
  assert.deepEqual(dense.shift.inputs.model, ["model", 0]);
  assert.throws(() => build({ sparseRatio: 1 }), /Sparse ratio/);
  assert.throws(() => build({ loras: [{ ...loras[0], name: "unknown" }] }), /not available/);
});

test("Find people follows the selected interval and maps tracks to distinct characters", () => {
  const preview = buildTrackPreview(input, catalog, source).prompt;
  assert.equal(preview.source.inputs.skip_first_frames, 36);
  assert.equal(preview.tracking_size.inputs.resolution_steps, 2);
  assert.ok(preview.track_preview && !preview.model);
  const g = build({ assignments: ["one", "", "two", "one"], signature: "a".repeat(64) }, [picture, { name: "two.png" }]);
  assert.deepEqual(g.track, preview.track);
  assert.equal(g.tracks.inputs.selection, "[1,0,2,1]");
  assert.deepEqual(g.reference.inputs["ref_images.ref_image_1"], ["picture_2", 0]);
  assert.deepEqual(g.shots.inputs.role_map, ["tight", 2]);
  const portrait = { assignments: ["", "@portrait"], signature: "a".repeat(64) };
  assert.throws(() => build(portrait), /Attach the portrait/);
  assert.equal(build({ ...portrait, picture: picture.name }).tracks.inputs.selection, "[0,1]");
  assert.throws(() => build({ assignments: [""], signature: "a".repeat(64) }), /Assign/);
  assert.throws(() => build({ assignments: ["one"] }), /Find people/);
});

test("Object Edit can follow a painted region, remove objects, replace surroundings or render a full scene", () => {
  const painted = { mode: "change", target: "shirt", prompt: "blue", initialMask: "mask.png" };
  const g = build(painted, []);
  assert.deepEqual(g.track, buildTrackPreview({ ...input, ...painted }, catalog, source).prompt.track);
  assert.deepEqual(g.track.inputs.initial_mask, ["initial", 0]);
  assert.equal(g.track.inputs.conditioning, undefined);
  assert.equal(g.plan.inputs.change_to, "blue");
  assert.equal(g.picture, undefined);
  assert.equal(build({ mode: "remove", target: "chair" }, []).reference.inputs["ref_videos.ref_video_0"], undefined);
  assert.equal(build({ mode: "background" }).mask.inputs.flip_input, true);
  assert.equal(build({ mode: "scene" }).grey.inputs.neutral_background, true);
  assert.throws(() => build({ mode: "unsupported" }, []), /Edit mode/);
  assert.throws(() => build({ mode: "change", target: "shirt" }, []), /Describe/);
  assert.throws(() => build({ mode: "scene" }, []), /picture/);
});

test("Only Object Edit composites H3's sampled mask at source size before review", () => {
  const settings = { mode: "change", target: "bag" };
  const g = build(settings);
  assert.equal(input.keepOriginalDetail, true);
  assert.equal(g.slice.inputs.crop, "disabled");
  assert.equal(g.chain.inputs.crop, "disabled");
  assert.deepEqual(g.edit_segment.inputs, {
    masks: ["edit_masks", 0], segment: ["segment", 0], latent: ["context", 3],
    trim_frames: ["context", 1], start: ["offset", 1],
  });
  assert.deepEqual(g.end.inputs.segment, ["edit_segment", 0]);
  assert.deepEqual(g.composite.inputs, { video: ["assembled", 0], source: ["source", 0], masks: ["edit_masks", 0] });
  assert.deepEqual(g["47"].inputs.video, ["composite", 0]);
  for (const mode of ["change", "remove", "swap", "background", "scene"]) {
    const raw = build({ ...settings, mode, keepOriginalDetail: mode !== "change", maskUpscale: true, protectFaces: true });
    assert.equal(raw.edit_masks, undefined);
    assert.equal(raw.composite, undefined);
    assert.deepEqual(raw["47"].inputs.video, ["assembled", 0]);
  }
});

test("Face protection and RTX are optional final passes and reuse tracking and H3 checkpoints", () => {
  const settings = { mode: "change", target: "bag" };
  const g = build(settings);
  const enhanced = build({ ...settings, protectFaces: true, maskUpscale: true, rtxQuality: "ULTRA" });
  assert.deepEqual(enhanced.track, g.track);
  assert.deepEqual(enhanced.chain, g.chain);
  assert.deepEqual(enhanced.composite.inputs, { ...g.composite.inputs, protect_faces: "ON", rtx_quality: "ULTRA" });
  const run = (options, features) => buildVideoEdit({ ...input, ...settings, ...options }, { ...catalog, ...features }, source, [picture]);
  assert.throws(() => run({}, { h3Detail: false }), /Keep original detail/);
  assert.doesNotThrow(() => run({ keepOriginalDetail: false }, { h3Detail: false }));
  assert.throws(() => run({ protectFaces: true }, { faceProtection: false }), /InsightFace/);
  assert.throws(() => run({ maskUpscale: true }, { nodes: nodes.filter(n => n !== "RTXVideoSuperResolution") }), /NVIDIA RTX/);
  assert.throws(() => run({ maskUpscale: true }, { maskRtx: false }), /RTX support/);
  assert.throws(() => run({ maskUpscale: true, rtxQuality: "unknown" }), /RTX VSR quality/);
});

test("Object selections reuse the preview and filter both H3 masks before background inversion", () => {
  for (const mode of ["change", "remove", "background"]) {
    const settings = { mode, target: "clothing", prompt: "blue", signature: "c".repeat(64), objectTracks: [5, 0] };
    const preview = buildTrackPreview({ ...input, ...settings }, catalog, source).prompt;
    const g = build(settings, []);
    assert.equal(g.track.inputs.cache_key, preview.track.inputs.cache_key);
    assert.equal(g.track.inputs.reuse_signature, settings.signature);
    assert.deepEqual(g.area.inputs.track_data, ["tracks", 0]);
    if (mode !== "remove") assert.deepEqual(g.tight.inputs.track_data, ["tracks", 0]);
    assert.equal(g.mask.inputs.flip_input, mode === "background");
    assert.equal(g.tracks.inputs.objects, "[0,5]");
    assert.equal(g.tracks.inputs.signature, settings.signature);
    const changed = build({ ...settings, objectTracks: [1] }, []);
    assert.deepEqual(changed.track, g.track);
    assert.notEqual(changed.chain.inputs.run_name, g.chain.inputs.run_name);
    for (const change of [{ objectTracks: [] }, { objectTracks: [0, 0] }, { objectTracks: [-1] }, { objectTracks: ["1"] },
      { signature: "" }, { initialMask: "paint.png" }]) assert.throws(() => build({ ...settings, ...change }, []), /select at least/);
  }
});

test("Video Edit uploads a clip and a single photo, queues, reviews and saves through the shared server", async t => {
  const mock = createMockComfy({ pruna: files });
  await once(mock.server.listen(0, "127.0.0.1"), "listening");
  const app = createApp({ comfyUrl: "http://127.0.0.1:" + mock.server.address().port });
  await once(app.listen(0, "127.0.0.1"), "listening");
  t.after(() => {
    for (const socket of mock.sockets) socket.destroy();
    app.close(); mock.server.close();
  });
  async function call(path, body, type = "application/json") {
    const response = await fetch("http://127.0.0.1:" + app.address().port + "/api/" + path,
      body ? { method: "POST", headers: { "Content-Type": type }, body: Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {});
    const data = await response.json();
    assert.equal(response.status, 200, data.error);
    return data;
  }
  const { defaults, modelSetup, catalog: features } = await call("bootstrap?panel=video-edit");
  assert.ok(!modelSetup);
  assert.ok(features.h3Detail && features.maskRtx && features.faceProtection);
  const clip = await call("post-upload?panel=video-edit&kind=video", Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex"), "video/mp4");
  const photo = await call("upload?panel=video-edit", makePng(121, 221), "image/png");
  const job = await call("generate", { ...defaults, panel: "video-edit", source: clip.name, picture: photo.name });
  assert.equal(job.workspaceId, "video-edit");
  assert.ok(!job.autoApprove);
  const entry = mock.jobs.get(job.id);
  assert.equal(entry.graph.picture.inputs.image, photo.name);
  entry.status = "approval";
  const review = await call("jobs/" + job.id);
  assert.equal(review.approval.images[0].media_type, "video");
  await call("decision", { id: job.id, requestId: review.approval.request_id, decision: "accept" });
  assert.equal((await call("jobs/" + job.id)).status, "saved");

  const queueLongEdit = (autoApprove = false) => call("generate", { ...defaults, panel: "video-edit", autoApprove, duration: 14, source: clip.name, picture: photo.name });
  async function outOfMemory(id) {
    const failed = mock.jobs.get(id);
    failed.status = "failed";
    failed.error = "CUDA out of memory.";
    const before = mock.jobs.size;
    mock.send({ type: "execution_error", data: { prompt_id: id, node_id: "sample", exception_message: failed.error } });
    for (let i = 0; i < 80 && mock.jobs.size === before; i++) await delay(15);
    assert.equal(mock.jobs.size, before + 1);
    return [...mock.jobs.keys()].at(-1);
  }
  const first = await queueLongEdit();
  const second = await outOfMemory(first.id);
  const last = await outOfMemory(second);
  const resumed = await call("jobs/" + first.id);
  assert.equal(resumed.retrySeconds, 10);
  assert.equal(resumed.status, "running");
  assert.equal(mock.jobs.get(last).graph.plan.inputs.seed, first.seed);
  mock.jobs.get(last).status = "approval";
  const afterRetry = await call("jobs/" + first.id);
  assert.equal(afterRetry.status, "approval");
  await call("decision", { id: first.id, requestId: afterRetry.approval.request_id, decision: "accept" });
  assert.equal((await call("jobs/" + first.id)).status, "saved");
  const automatic = await queueLongEdit(true);
  assert.equal(automatic.autoApprove, true);
  const retry = mock.jobs.get(await outOfMemory(automatic.id));
  retry.status = "approval";
  for (let i = 0; i < 100 && retry.status !== "saved"; i++) await delay(25);
  assert.equal((await call("jobs/" + automatic.id)).status, "saved");
  const next = await queueLongEdit(true);
  const retried = await outOfMemory(next.id);
  await call("cancel", { id: next.id });
  assert.equal(mock.jobs.get(retried).status, "discarded");

  const disconnected = await queueLongEdit();
  const count = mock.jobs.size;
  Object.assign(mock.jobs.get(disconnected.id), { status: "failed", error: "Allocation on device" });
  const polls = await Promise.all([call("jobs/" + disconnected.id), call("jobs/" + disconnected.id)]);
  assert.ok(polls.every(state => state.retrySeconds === 12));
  await call("cancel", { id: disconnected.id });
  assert.equal(mock.jobs.size, count + 1);
  const invalid = await queueLongEdit();
  Object.assign(mock.jobs.get(invalid.id), { status: "failed", error: "Invalid video" });
  assert.equal((await call("jobs/" + invalid.id)).status, "failed");
  assert.equal(mock.jobs.size, count + 2);
});
