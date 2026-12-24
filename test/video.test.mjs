import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { buildVideoPrompt, buildVideoFinish, buildSequencePrompt, buildVideoImport, buildSoundtrack, trackVideoTime, VIDEO_CONTINUATION_CLASSES, VIDEO_OPTIONAL_CLASSES, VIDEO_DEFAULTS, VIDEO_ENHANCE_NODE, VIDEO_ENHANCE_INSTRUCTIONS } from "../video.mjs";
import { maxExtension, promptReferenceTags, referenceTags, videoDimensions, videoFrames, VIDEO_CONTEXTS } from "../public/video-size.js";
import { postAsset } from "../post.mjs";
import { createApp } from "../server.mjs";
import { CATALOG, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const imageBytes = makePng(321, 481), asset = postAsset(imageBytes, "image");
const values = (extra = {}) => ({ ...structuredClone(VIDEO_DEFAULTS), prompt: "A paper boat floats across a quiet pond. Birds sing nearby.", ...extra });
const director = { ...CATALOG, nodes: [...CATALOG.nodes, ...VIDEO_OPTIONAL_CLASSES, "LoadAudio"] };

test("audio enhancement keeps the approved source and skips MMAudio at zero background level", () => {
  const settings = { level: 0, followMotion: false, description: "" };
  const original = { filename: "VideoSequence_00001_.mp4", subfolder: "Cuts", type: "output" };
  const { prompt, originalVideo } = buildSoundtrack(settings, director, original);
  assert.deepEqual(originalVideo, original);
  assert.equal(prompt.enhance_audio.class_type, "ArcshiftEnhanceVideoAudio");
  assert.equal(prompt.enhance_audio.inputs.subfolder, "Cuts");
  assert.equal(prompt.enhance_audio.inputs.follow_motion, false);
  assert.equal(prompt.sound_model, undefined);
  assert.equal(prompt["47"].class_type, "ArcshiftVideoApproval");
  assert.deepEqual(prompt["47"].inputs.video, ["enhance_audio", 0]);
  assert.equal(prompt["69"].class_type, "ArcshiftSaveEnhancedAudio");
  assert.deepEqual(prompt["69"].inputs.video, ["47", 0]);
  assert.throws(() => buildSoundtrack(settings, director, { ...original, type: "temp" }), /approved/);
  assert.throws(() => buildSoundtrack({ ...settings, level: 1.1 }, director, original), /level/);
  assert.throws(() => buildSoundtrack({ ...settings, level: 0.3 }, director, original), /MMAudio/);
  const mmaudio = ["mmaudio_large_44k_v2_fp16", "mmaudio_vae_44k_fp16", "mmaudio_synchformer_fp16",
    "apple_DFN5B-CLIP-ViT-H-14-384_fp16"].map(name => name + ".safetensors");
  const full = buildSoundtrack({ ...settings, followMotion: true, description: "Rain", level: 0.3 }, { ...director, mmaudio }, original).prompt;
  assert.deepEqual(full.enhance_audio.inputs.model, ["sound_model", 0]);
  assert.deepEqual(full.enhance_audio.inputs.features, ["features", 0]);
  assert.equal(full.enhance_audio.inputs.follow_motion, true);
  assert.equal(full.enhance_audio.inputs.description, "Rain");
  assert.equal(full.h3_sample, undefined);
});

test("video templates use the same reference numbering and prompts as the H3 graph", async () => {
  const catalog = JSON.parse(await readFile(new URL("../public/video-templates.json", import.meta.url), "utf8"));
  const references = [
    { kind: "image", name: asset.name }, { kind: "image", name: asset.name },
    { kind: "video", name: postAsset(Buffer.from("0000ftypisom"), "video").name, soundtrack: true },
  ];
  assert.deepEqual(promptReferenceTags(catalog.ref2va["Replace person"]), ["<Video 1>", "<Picture 1>"]);
  for (const mode of ["i2va", "t2va", "ref2va", "continuation"]) {
    assert.ok(Object.keys(catalog[mode]).length);
    for (const [name, prompt] of Object.entries(catalog[mode])) {
      assert.ok(name.trim() && prompt.trim());
      const continuation = mode === "continuation";
      if (mode === "ref2va") assert.ok(promptReferenceTags(prompt).length, name);
      else assert.deepEqual(promptReferenceTags(prompt), [], name);
      const settings = values({ mode: continuation ? "t2va" : mode, prompt, references });
      const graph = buildVideoPrompt(settings, director, asset, null, continuation ? "saved" : "").prompt;
      assert.equal(graph.h3_conditioning.inputs.prompt, prompt);
    }
  }
});

test("REF2VA anchors an optional first frame without renumbering references or repeating it on continuation", () => {
  const references = [{ kind: "image", name: asset.name }];
  const settings = values({ mode: "ref2va", references, prompt: "The woman from <Picture 1> turns.", scaleMode: "mp", width: 960, height: 640 });
  const frame = { ...asset, type: "temp" };
  const graph = buildVideoPrompt(settings, director, frame).prompt;
  assert.equal(graph.source.class_type, "WebcamCapture");
  assert.equal(graph.h3_first_guide.class_type, "MiniMaxH3AddGuide");
  assert.deepEqual(graph.h3_first_guide.inputs, { positive: ["h3_conditioning", 0], latent: ["h3_conditioning", 1],
    vae: ["h3_vae", 0], image: ["h3_first_frame", 0], frame_idx: 0 });
  assert.deepEqual(graph.h3_continue.inputs.positive, ["h3_first_guide", 0]);
  assert.equal(graph.h3_conditioning.inputs.first_frame, undefined);
  assert.deepEqual(graph.h3_conditioning.inputs["ref_images.ref_image_0"], ["h3_ref_image_0", 0]);
  assert.ok(graph.h3_conditioning.inputs.width < graph.h3_conditioning.inputs.height);
  assert.equal(buildVideoPrompt(settings, director, frame, null, "previous").prompt.h3_first_guide, undefined);
  const legacy = { ...director, nodes: director.nodes.filter(name => name !== "MiniMaxH3AddGuide") };
  assert.equal(buildVideoPrompt(settings, legacy).prompt.h3_first_guide, undefined);
  assert.throws(() => buildVideoPrompt(settings, legacy, frame), /MiniMaxH3AddGuide/);
});

test("REF2VA pairs video soundtracks by slot and numbers them before standalone audio", () => {
  const sound = postAsset(Buffer.from("RIFF0000WAVEfmt "), "audio");
  const movie = postAsset(Buffer.from("0000ftypisom"), "video");
  const references = [
    { kind: "audio", name: sound.name }, { kind: "video", name: movie.name },
    { kind: "image", name: asset.name }, { kind: "video", name: movie.name, soundtrack: true },
  ];
  assert.deepEqual(referenceTags(references), [["<Audio 2>"], ["<Video 1>"], ["<Picture 1>"], ["<Video 2>", "<Audio 1>"]]);
  const settings = values({ mode: "ref2va", references, refImageSize: "max" });
  const graph = buildVideoPrompt(settings, director).prompt;
  const inputs = graph.h3_conditioning.inputs;
  assert.equal(graph.h3_conditioning.class_type, "MiniMaxH3ReferenceToVideo");
  assert.deepEqual(inputs["ref_images.ref_image_0"], ["h3_ref_image_0", 0]);
  assert.deepEqual(inputs["ref_videos.ref_video_1"], ["h3_ref_video_1", 0]);
  assert.equal(inputs["ref_video_audios.ref_video_audio_0"], undefined);
  assert.deepEqual(inputs["ref_video_audios.ref_video_audio_1"], ["h3_ref_video_1", 1]);
  assert.deepEqual(inputs["ref_audios.ref_audio_0"], ["h3_ref_audio_0", 0]);
  assert.equal(inputs.ref_image_size, "max");
  assert.equal(graph.h3_ref_audio_0.inputs.audio, sound.name);
  assert.throws(() => buildVideoPrompt({ ...settings, prompt: "Use <Video 3>." }, director), /No reference/);
  assert.throws(() => buildVideoPrompt(settings, CATALOG), /Missing ComfyUI nodes/);
  for (const invalid of [[], [null], [{ kind: "image", name: "../image.png" }], [{ kind: "video", name: asset.name }],
    Array(4).fill(references[0]), Array(4).fill(references[1]), Array(10).fill(references[2])]) {
    assert.throws(() => buildVideoPrompt({ ...settings, references: invalid }, director), { name: "Error" });
  }
  assert.throws(() => postAsset(imageBytes, "audio"), /WAV/);
});

test("REF2VA isolates only selected photos and scales only selected video inputs", () => {
  const image = { kind: "image", name: asset.name };
  const video = { kind: "video", name: postAsset(Buffer.from("0000ftypisom"), "video").name, soundtrack: true };
  const settings = values({ mode: "ref2va", references: [image, video], scaleMode: "dimensions", width: 704, height: 1280 });
  const build = (references, catalog = director) => buildVideoPrompt({ ...settings, references }, catalog).prompt;
  const original = build([image, video]);
  const defaults = build([{ ...image, identityOnly: false }, { ...video, quality: "native" }], { ...director, maskModels: [], referenceQualities: [] });
  assert.equal(defaults.h3_continue.inputs.model_id, original.h3_continue.inputs.model_id);
  assert.deepEqual(JSON.parse(defaults.h3_continue.inputs.model_id).references, [image, video]);
  assert.equal(defaults.h3_identity_sam, undefined);
  assert.equal(defaults.h3_ref_video_0.inputs.quality, undefined);

  const person = { ...image, identityOnly: true };
  const reduced = { ...video, quality: "balanced" };
  const references = [person, image, person, reduced, video];
  const graph = build(references);
  const profile = JSON.parse(graph.h3_continue.inputs.model_id);
  assert.deepEqual(profile.references, references);
  assert.equal(profile.identityModel, director.maskModels[0]);
  assert.equal(graph.h3_identity_text.inputs.text, "person");
  assert.equal(graph.h3_ref_image_0_detect.inputs.individual_masks, true);
  assert.deepEqual(graph.h3_ref_image_0.inputs.masks, ["h3_ref_image_0_detect", 0]);
  assert.equal(graph.h3_ref_image_1.class_type, "LoadImage");
  assert.deepEqual(graph.h3_ref_image_2_detect.inputs.model, graph.h3_ref_image_0_detect.inputs.model);
  assert.deepEqual(graph.h3_conditioning.inputs["ref_images.ref_image_0"], ["h3_ref_image_0", 0]);
  assert.deepEqual(graph.h3_ref_video_0.inputs, { ...original.h3_ref_video_0.inputs, quality: "balanced" });
  assert.equal(graph.h3_ref_video_1.inputs.quality, undefined);
  for (const key of ["width", "height", "length", "ref_video_audios.ref_video_audio_0"]) {
    assert.deepEqual(graph.h3_conditioning.inputs[key], original.h3_conditioning.inputs[key]);
  }
  assert.throws(() => build([person], { ...director, maskModels: [] }), /Install SAM3/);
  assert.throws(() => build([reduced], { ...director, referenceQualities: [] }), /Restart ComfyUI/);
  assert.throws(() => build([{ ...image, identityOnly: "yes" }]), /Identity only/);
  assert.throws(() => build([{ ...video, quality: "unlimited" }]), /Reference quality/);
});

test("Refinement samples the selected state once with separate controls and retains the original cut", () => {
  const catalog = { ...director, latentUpscalers: ["h3.safetensors"] };
  const take = { profile: { width: 1280, height: 704 }, frames: 158, trim: 39, checkpoint: "chosen" };
  const settings = values({ mode: "t2va", scaleMode: "dimensions", width: 1920, height: 1088, steps: 4 });
  const build = (changes, source = take) => buildVideoPrompt(settings, catalog, null, null, "", {
    take: source, finish: { upscaler: "h3.safetensors", denoise: 0.42, keepAudio: true, ...changes },
  }).prompt;
  const graph = build();
  assert.equal(graph.h3_load_state.inputs.state_filename, "chosen");
  assert.equal(graph.h3_conditioning.inputs.length, 158);
  assert.equal(graph.h3_take_timing.inputs.trim, 39);
  assert.deepEqual(graph.h3_sample.inputs.latent_image, ["h3_upscale", 0]);
  assert.deepEqual(graph.h3_trim.inputs.timing, ["h3_take_timing", 0]);
  assert.deepEqual(graph.h3_unload_model.inputs.original_audio, ["h3_load_state", 0]);
  assert.deepEqual(graph.h3_audio.inputs.samples, ["h3_unload_model", 1]);
  assert.equal(build({ keepAudio: false }).h3_unload_model.inputs.original_audio, undefined);
  assert.equal(graph.h3_scheduler.inputs.denoise, 0.42);
  assert.equal(graph.h3_scheduler.inputs.steps, 4);
  assert.ok(!graph.h3_save_state && !graph.h3_continue);
  assert.throws(() => build({ denoise: 0 }), /Denoise/);
  assert.throws(() => build({ upscaler: "../bogus" }), /upscaler/);
  assert.throws(() => build({}, { ...take, profile: settings }), /larger canvas/);
});

test("RIFE works independently or after Derope, with original audio and the cut restored before interpolation", () => {
  const catalog = { ...director, deropeSchedulers: ["beta"], rife: true };
  const take = { profile: values({ width: 1280, height: 704, scaleMode: "dimensions" }), frames: 158, trim: 39, checkpoint: "chosen" };
  const options = { method: "rife", fps: 48 };
  const graph = buildVideoFinish(take, options, catalog).prompt;
  assert.ok(!graph.h3_sample && !graph.h3_model && !graph.h3_upscale && !graph.h3_unload_model);
  assert.equal(graph.h3_rife.inputs.multiplier, 2);
  assert.equal(graph.processed.inputs.fps, 48);
  assert.deepEqual(graph.h3_rife.inputs.frames, ["h3_trim", 0]);
  assert.deepEqual(graph.processed.inputs.audio, ["h3_trim", 1]);
  assert.throws(() => buildVideoFinish(take, options, { ...catalog, rife: false }), /RIFE/);
  assert.throws(() => buildVideoFinish(take, { ...options, fps: 24 }, catalog), /rate/);
  const finish = { ...take.profile, method: "derope", denoise: 0.5, fps: 60 };
  const pass = buildVideoFinish(take, finish, catalog).prompt;
  assert.deepEqual(pass.h3_sample.inputs.latent_image, ["h3_derope_init", 0]);
  assert.deepEqual(pass.h3_audio.inputs.samples, ["h3_load_state", 0]);
  assert.deepEqual(pass.h3_decode.inputs.samples, ["h3_unload_model", 0]);
  assert.deepEqual(buildVideoFinish(take, { ...finish, unloadH3: false }, catalog).prompt.h3_decode.inputs.samples, ["h3_sample", 1]);
  assert.deepEqual(pass.h3_trim.inputs.images, ["h3_derope_recover", 0]);
  assert.deepEqual(pass.h3_derope_recover.inputs.hold_map, pass.h3_derope_sound.inputs.hold_map);
  assert.equal(pass.h3_scheduler.inputs.inject, 0.5);
  assert.equal(pass.h3_rife.inputs.multiplier, 5);
  assert.equal(pass.processed.inputs.fps, 60);
  assert.throws(() => buildVideoFinish(take, finish, { ...catalog, deropeSchedulers: [] }), /Derope scheduler/);
});

test("H3 independently releases the encoder before sampling and the model before both decoders", () => {
  const settings = values({ mode: "t2va", lowVram: false });
  const build = (extra, catalog = director) => buildVideoPrompt({ ...settings, ...extra }, catalog).prompt;
  assert.equal(VIDEO_DEFAULTS.unloadTextEncoder, true);
  assert.equal(VIDEO_DEFAULTS.unloadH3, true);
  const graph = build({}), off = build({ unloadTextEncoder: false });
  assert.deepEqual(graph.h3_unload_encoder.inputs, { clip: ["h3_clip", 0], conditioning: ["h3_continue", 0] });
  assert.deepEqual(graph.h3_guider.inputs.conditioning, ["h3_unload_encoder", 0]);
  assert.deepEqual(graph.h3_unload_model.inputs, { model: graph.h3_guider.inputs.model, samples: ["h3_sample", 1] });
  assert.deepEqual(graph.h3_decode.inputs.samples, ["h3_unload_model", 0]);
  assert.deepEqual(graph.h3_audio.inputs.samples, ["h3_unload_model", 1]);
  assert.deepEqual(off.h3_unload_model, graph.h3_unload_model);
  const keep = build({ unloadH3: false });
  assert.ok(!keep.h3_unload_model && keep.h3_unload_encoder);
  assert.deepEqual(keep.h3_decode.inputs.samples, ["h3_sample", 1]);
  assert.deepEqual(keep.h3_audio.inputs.samples, ["h3_sample", 1]);
  assert.deepEqual(keep.h3_continue, graph.h3_continue);
  assert.deepEqual(keep.h3_save_state, graph.h3_save_state);
  assert.deepEqual(keep.h3_sample, graph.h3_sample);
  assert.ok(!graph.h3_low_attention && !graph.h3_low_ff && !off.h3_unload_encoder);
  assert.deepEqual(off.h3_guider.inputs.conditioning, ["h3_continue", 0]);
  assert.equal(graph.h3_continue.inputs.model_id, off.h3_continue.inputs.model_id);
  assert.deepEqual(graph.h3_sample, off.h3_sample);
  assert.ok(!build({}, CATALOG).h3_unload_encoder);
  assert.ok(!build({}, CATALOG).h3_unload_model);
  assert.throws(() => build({ unloadH3: "yes" }), /Unload H3 model/);
  assert.throws(() => build({ unloadTextEncoder: "yes" }), /Unload text encoder/);
});

test("H3 scopes sampling headroom to compatible graphs with Low VRAM off", () => {
  const settings = values({ mode: "t2va", lowVram: false });
  const older = { ...director, nodes: director.nodes.filter((node) => node !== "ArcshiftH3SamplingHeadroom") };
  const before = buildVideoPrompt(settings, older).prompt;
  const graph = buildVideoPrompt(settings, director).prompt;
  assert.ok(!before.h3_headroom);
  assert.deepEqual(graph.h3_headroom.inputs.model, before.h3_guider.inputs.model);
  for (const node of [graph.h3_guider, graph.h3_scheduler, graph.h3_unload_model]) {
    assert.deepEqual(node.inputs.model, ["h3_headroom", 0]);
  }
  assert.deepEqual(graph.h3_sample, before.h3_sample);
  assert.deepEqual(graph.h3_continue, before.h3_continue);
  assert.deepEqual(graph.h3_noise, before.h3_noise);
  const low = buildVideoPrompt({ ...settings, lowVram: true }, director).prompt;
  assert.ok(!low.h3_headroom && low.h3_low_attention && low.h3_low_ff);
});

test("Qwen headroom wraps only REF2VA video conditioning, keeping the same generation and continuation settings", () => {
  const video = { kind: "video", name: postAsset(Buffer.from("0000ftypisom"), "video").name, soundtrack: true, quality: "balanced" };
  const settings = values({ mode: "ref2va", references: [video], lowVram: false, randomSeed: false, seed: 123456789012345 });
  const older = { ...director, nodes: director.nodes.filter((node) => node !== "ArcshiftH3EncoderHeadroom") };
  const before = buildVideoPrompt(settings, older).prompt;
  const graph = buildVideoPrompt(settings, director).prompt;
  assert.deepEqual(graph.h3_encoder_headroom, { class_type: "ArcshiftH3EncoderHeadroom", inputs: {
    clip: ["h3_clip", 0], vae: ["h3_vae", 0], audio_vae: ["h3_audio_vae", 0],
  } });
  assert.deepEqual(graph.h3_conditioning.inputs, { ...before.h3_conditioning.inputs, clip: ["h3_encoder_headroom", 0] });
  for (const id of ["h3_noise", "h3_continue", "h3_sample", "h3_headroom", "h3_unload_encoder", "h3_ref_video_0"]) {
    assert.deepEqual(graph[id], before[id]);
  }
  for (const bypass of [before, buildVideoPrompt({ ...settings, lowVram: true }, director).prompt,
    buildVideoPrompt({ ...settings, references: [{ kind: "image", name: asset.name }] }, director).prompt]) {
    assert.equal(bypass.h3_encoder_headroom, undefined);
    assert.deepEqual(bypass.h3_conditioning.inputs.clip, ["h3_clip", 0]);
  }
});

test("Video timings measure setup and sampler startup separately and stop before approval", () => {
  const state = {};
  const tick = (now, node, type = "executing") => trackVideoTime(state, type, { node, value: 1 }, now);
  tick(0, null, "execution_start");
  tick(5, "h3_conditioning"); tick(12, "h3_continue"); tick(15, "h3_sample");
  tick(55, "h3_sample", "progress"); tick(64, "h3_unload_model"); tick(65, "h3_decode"); tick(69, "47");
  tick(1600, "69"); tick(1700, null);
  assert.deepEqual(state.phases, { Setup: 5, Conditioning: 7, Context: 3, "Sampler startup + step 1": 40, "Remaining steps": 9, "H3 unload": 1, Decode: 4 });
});

test("Continuation adds only new footage and rejects unsupported transitions or timing", () => {
  const settings = values({ mode: "t2va" });
  const build = (options, duration = 4) => buildVideoPrompt({ ...settings, duration }, director, null, null, "saved", options).prompt;
  const baseline = build({});
  assert.equal(baseline.h3_continue.class_type, "ArcshiftH3ContinueAV");
  assert.deepEqual(baseline.h3_sample.inputs.latent_image, ["h3_conditioning", 1]);
  for (const contextFrames of VIDEO_CONTEXTS) for (const transition of ["lock", "blend"]) {
    assert.equal(build({ contextFrames, transition }, 5).h3_conditioning.inputs.length, contextFrames + 119);
    for (let seconds = 1; seconds <= maxExtension(contextFrames); seconds++) {
      const { length } = build({ contextFrames, transition }, seconds).h3_conditioning.inputs;
      assert.equal(length % 17, 5);
      assert.ok(length <= 379 && Math.abs(length - contextFrames - seconds * 24) <= 8);
    }
    const graph = build({ contextFrames, transition });
    assert.equal(graph.h3_continue.inputs.model_id, baseline.h3_continue.inputs.model_id);
    assert.equal(graph.h3_continue.inputs.context_frames, contextFrames);
    assert.equal(graph.h3_conditioning.inputs.length - contextFrames, 102);
    assert.deepEqual(graph.h3_sample.inputs.latent_image, ["h3_continue", 2]);
    assert.throws(() => build({ contextFrames }, maxExtension(contextFrames) + 1), /Extension length/);
  }
  assert.throws(() => build({ contextFrames: 40 }), /context/);
  assert.throws(() => build({ transition: "other" }), /method/);
  const old = { ...CATALOG, nodes: [...CATALOG.nodes, ...VIDEO_CONTINUATION_CLASSES] };
  assert.throws(() => buildVideoPrompt(settings, old, null, null, "saved", { transition: "lock" }), /MaskedContext/);
});

test("Imported clips and final cuts use only the selected VAEs and approved state chain", () => {
  const movie = postAsset(Buffer.from("0000ftypisom"), "video");
  const graph = buildVideoImport(values(), director, movie, 5, 39).prompt;
  assert.equal(graph.h3_continue.inputs.length, 39);
  assert.equal(graph.h3_sample, undefined);
  assert.deepEqual(graph.h3_save_state.inputs.latent, ["h3_continue", 0]);
  assert.throws(() => buildVideoImport(values(), director, movie, 1, 39), /End time/);
  assert.throws(() => buildVideoImport(values(), director, movie, 2, 40), /length/);
  const profile = JSON.parse(graph.h3_continue.inputs.model_id);
  const first = { profile, checkpoint: "first", trim: 0 };
  const second = { profile, checkpoint: "second", previous: "first", trim: 39, blend: true };
  const cut = buildSequencePrompt([first, second], director).prompt;
  assert.equal(cut["69"].class_type, "ArcshiftH3RenderSequence");
  assert.deepEqual(JSON.parse(cut["69"].inputs.clips)[1], { checkpoint: "second", trim: 39, blend: true });
  assert.throws(() => buildSequencePrompt([second, first], director), /consecutive/);
});

test("H3 builds I2VA and T2VA with independent size modes, audio, patches, LoRAs and approval before saving", () => {
  for (const mode of ["i2va", "t2va"]) for (const scaleMode of ["mp", "dimensions"]) {
    const settings = values({ mode, scaleMode }), { prompt: graph, seed } = buildVideoPrompt(settings, CATALOG, asset);
    assert.equal(seed, settings.seed);
    const size = graph.h3_conditioning.inputs;
    assert.equal(size.width % 32, 0); assert.equal(size.height % 32, 0); assert.equal(size.length, 124);
    if (scaleMode === "dimensions") { assert.equal(size.width, 1344); assert.equal(size.height, 768); }
    else if (mode === "i2va") { assert.ok(size.width < size.height); assert.ok(Math.abs(size.width / size.height - 321 / 481) < 0.04); }
    else assert.ok(size.width > size.height);
    assert.equal(!!graph.source, mode === "i2va"); assert.equal(!!size.first_frame, mode === "i2va");
    assert.equal(graph.h3_clip.inputs.type, "minimax");
    assert.equal(graph.h3_sparse.inputs.sparsity_ratio, settings.sparseRatio);
    assert.equal(graph.h3_low_attention.inputs.head_chunks, 4); assert.equal(graph.h3_low_ff.inputs.chunks, 2);
    assert.equal(graph.h3_cache.inputs.device, "cpu");
    assert.equal(graph.h3_loras, undefined);
    assert.equal(graph.h3_lora_fix.inputs.mode, "port");
    assert.deepEqual(graph.h3_audio.inputs.samples, ["h3_sample", 1]); assert.deepEqual(graph.h3_decode.inputs.samples, ["h3_sample", 1]);
    assert.deepEqual(graph.processed.inputs.audio, ["h3_audio", 0]); assert.equal(graph.processed.inputs.fps, 24);
    assert.equal(graph["47"].class_type, "ArcshiftVideoApproval"); assert.deepEqual(graph["69"].inputs.video, ["47", 0]);
    assert.equal(graph["69"].inputs.format, "mp4"); assert.equal(graph["69"].inputs["format.codec"], "h264"); assert.equal(graph["69"].inputs["format.codec.encoding.crf"], 10);
    assert.ok(!Object.values(graph).some((node) => /RefMod|ReferenceToVideo|Sharpen|Upscale|Interpolate|SigmaShift/.test(node.class_type)));
    for (const node of Object.values(graph)) for (const input of Object.values(node.inputs)) if (Array.isArray(input)) assert.ok(graph[input[0]], `Reference ${input[0]}`);
  }
  const off = buildVideoPrompt(values({ sparseRatio: 0, lowVram: false, h3Cache: false, loras: [] }), CATALOG, asset).prompt;
  assert.equal(off.h3_sparse, undefined); assert.equal(off.h3_cache, undefined); assert.equal(off.h3_low_ff, undefined); assert.equal(off.h3_loras, undefined);
  const personal = CATALOG.loras.find((name) => name.startsWith("H3/"));
  const withLora = buildVideoPrompt(values({ loras: [{ name: personal, enabled: true, strength: 0.5 }] }), CATALOG, asset).prompt;
  const stack = JSON.parse(withLora.h3_loras.inputs.stack_data);
  assert.deepEqual(stack.map(({ lora, on, str }) => ({ lora, on, str })), [{ lora: personal, on: true, str: 0.5 }]);
});

test("H3 validates the source, frame/size grids, models, LoRAs and switch values before queuing", () => {
  assert.throws(() => buildVideoPrompt(values(), CATALOG));
  for (const extra of [{ mode: "ref2va" }, { scaleMode: "short" }, { prompt: " " }, { steps: 0 }, { duration: 0.5 }, { duration: 5.75 }, { duration: 17 }, { sparseRatio: 1 }, { lowVram: "true" }, { h3Cache: 1 }, { scaleMode: "dimensions", width: 703 }, { megapixels: 0 }, { model: "../model" }, { audioVae: "missing" }, { scheduler: "invalid" }, { loras: [{ name: "../lora", enabled: true, strength: 1 }] }]) assert.throws(() => buildVideoPrompt(values(extra), CATALOG, asset));
  assert.throws(() => buildVideoPrompt(values(), { ...CATALOG, nodes: [] }, asset), /Missing ComfyUI nodes/);
  assert.equal(videoFrames(5), 124); assert.equal(videoFrames(10), 243); assert.equal(videoFrames(16), 379);
  assert.equal(buildVideoPrompt(values({ duration: 16 }), CATALOG, asset).prompt.h3_conditioning.inputs.length, 379);
  assert.deepEqual(videoDimensions(values({ mode: "t2va", scaleMode: "dimensions", width: 640, height: 352 }), null), { width: 640, height: 352 });
});

test("H3 API shares visual RefMods with Pruna and applies them in both video modes", async () => {
  const refmod = "studio/12345678-1234-1234-1234-123456789012/Character";
  const originalRefModel = "minimax_h3_ref2va.safetensors";
  const mock = createMockComfy({ pruna: { models: [originalRefModel], refmods: [{ name: refmod, kind: "image" }, { name: "Voice", kind: "audio" }] } });
  mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
  const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}` }); app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  const call = async (path, data) => { const response = await fetch(origin + path, { method: data ? "POST" : "GET", headers: data ? { "Content-Type": "application/json" } : {}, body: data ? JSON.stringify(data) : undefined }); return { status: response.status, data: await response.json() }; };
  try {
    const bootstrap = await call("/api/bootstrap?panel=video"); assert.equal(bootstrap.data.connectionError, null);
    assert.deepEqual(bootstrap.data.defaults, VIDEO_DEFAULTS);
    assert.ok(bootstrap.data.catalog.models.every((name) => /^H3[\\/]/i.test(name)));
    assert.deepEqual(bootstrap.data.catalog.loras, CATALOG.loras);
    assert.equal(bootstrap.data.catalog.loraChoices, undefined);
    assert.deepEqual(bootstrap.data.catalog.audioVaes, [VIDEO_DEFAULTS.audioVae]);
    const pruna = await call("/api/bootstrap?panel=pruna");
    assert.deepEqual(bootstrap.data.catalog.refmods, [refmod]);
    assert.deepEqual(pruna.data.catalog.refmods, [refmod]);
    assert.equal(bootstrap.data.catalog.refmodVae, VIDEO_DEFAULTS.vae);
    assert.equal(pruna.data.catalog.refmodVae, VIDEO_DEFAULTS.vae);
    const uploaded = await fetch(origin + "/api/post-upload?kind=image", { method: "POST", headers: { "Content-Type": "image/png" }, body: imageBytes }).then((response) => response.json());
    mock.setNodeError("MiniMaxH3ImageConditioning", 404);
    const creation = await call("/api/pruna/refmods", { name: "Video subject", images: [uploaded.name] });
    assert.equal(creation.status, 200, JSON.stringify(creation.data));
    assert.equal(mock.jobs.get(creation.data.id).graph.refmod_vae.inputs.vae_name, VIDEO_DEFAULTS.vae);
    await call("/api/cancel", { id: creation.data.id });
    const loras = [{ name: "H3/other.safetensors", enabled: true, strength: 0.5 }];
    const image = await call("/api/generate", { ...values({ refmod, refmodStrength: 0.65, loras }), panel: "video", source: uploaded.name });
    assert.equal(image.status, 200, JSON.stringify(image.data));
    const imageGraph = mock.jobs.get(image.data.id).graph;
    assert.equal(imageGraph.source.inputs.image, uploaded.name);
    assert.deepEqual(imageGraph.h3_conditioning.inputs.first_frame, ["h3_first_frame", 0]);
    mock.jobs.get(image.data.id).status = "approval";
    const state = (await call(`/api/jobs/${image.data.id}`)).data; assert.equal(state.approval.images[0].media_type, "video");
    const continuation = { id: image.data.id, prompt: "The boat keeps drifting and the camera follows.", duration: 4 };
    const enhanceAudio = { id: image.data.id, level: 0, followMotion: false, description: "" };
    assert.equal((await call("/api/video/enhance-audio", enhanceAudio)).status, 400);
    assert.equal((await call("/api/video/continue", continuation)).status, 404);
    await call("/api/decision", { id: image.data.id, requestId: state.approval.request_id, decision: "accept" });
    const saved = (await call(`/api/jobs/${image.data.id}`)).data;
    assert.equal(saved.status, "saved");
    assert.equal(saved.canContinueVideo, true);
    const enhanced = await call("/api/video/enhance-audio", { ...enhanceAudio, filename: "untrusted.mp4" });
    assert.equal(enhanced.status, 200, JSON.stringify(enhanced.data));
    const audioJob = mock.jobs.get(enhanced.data.id);
    assert.equal(audioJob.graph.enhance_audio.inputs.filename, saved.images[0].filename);
    audioJob.status = "approval";
    const reviewAudio = (await call("/api/jobs/" + enhanced.data.id)).data;
    assert.equal(reviewAudio.status, "approval");
    assert.equal(reviewAudio.approval.images[0].type, "temp");
    assert.equal(reviewAudio.originalVideo.filename, saved.images[0].filename);
    await call("/api/decision", { id: enhanced.data.id, requestId: reviewAudio.approval.request_id, decision: "accept" });
    const copy = (await call("/api/jobs/" + enhanced.data.id)).data;
    assert.equal(copy.originalVideo.filename, saved.images[0].filename);
    assert.equal(copy.canContinueVideo, undefined);
    assert.equal((await call("/api/video/enhance-audio", { ...enhanceAudio, id: enhanced.data.id })).status, 400);
    assert.equal((await call("/api/video/continue", { ...continuation, duration: 15 })).status, 400);
    const extension = await call("/api/video/continue", { ...continuation, refmod: "Voice", refmodStrength: 0, width: 32 });
    assert.equal(extension.status, 200, JSON.stringify(extension.data));
    const extended = mock.jobs.get(extension.data.id).graph;
    assert.equal(extended.source, undefined);
    assert.equal(extended.h3_conditioning.inputs.first_frame, undefined);
    assert.equal(extended.h3_conditioning.inputs.prompt, continuation.prompt);
    assert.equal(extended.h3_conditioning.inputs.width, imageGraph.h3_conditioning.inputs.width);
    assert.equal(extended.h3_conditioning.inputs.height, imageGraph.h3_conditioning.inputs.height);
    assert.equal(extended.h3_conditioning.inputs.length, 141);
    assert.deepEqual(JSON.parse(extended.h3_loras.inputs.stack_data), JSON.parse(imageGraph.h3_loras.inputs.stack_data).filter((lora) => lora.on));
    assert.deepEqual(extended.h3_refmod, imageGraph.h3_refmod);
    assert.equal(extended.h3_continue.inputs.model_id, imageGraph.h3_continue.inputs.model_id);
    const clean = await call("/api/video/continue", { ...continuation, loras: [] });
    const cleanGraph = mock.jobs.get(clean.data.id).graph;
    assert.equal(cleanGraph.h3_loras, undefined);
    assert.equal(cleanGraph.h3_continue.inputs.model_id, imageGraph.h3_continue.inputs.model_id);
    mock.jobs.get(clean.data.id).status = "saved";
    const approved = (await call("/api/jobs/" + clean.data.id)).data;
    assert.deepEqual(approved.clip.loras, []);
    assert.equal(approved.clip.hasOriginalImage, true);
    const guided = await call("/api/video/continue", { ...continuation, id: clean.data.id, originalRefModel });
    assert.equal(guided.status, 200, JSON.stringify(guided.data));
    const ref = mock.jobs.get(guided.data.id);
    assert.equal(ref.graph.h3_model.inputs.unet_name, originalRefModel);
    assert.equal(ref.graph.h3_conditioning.class_type, "MiniMaxH3ReferenceToVideo");
    assert.deepEqual(ref.graph.h3_ref_image_0, imageGraph.source);
    assert.equal(ref.graph.h3_first_guide, undefined);
    assert.equal(ref.graph.h3_continue.inputs.model_id, imageGraph.h3_continue.inputs.model_id);
    assert.deepEqual(ref.graph.h3_continue.inputs.previous_latent, ["h3_load_state", 0]);
    ref.status = "saved";
    assert.equal((await call("/api/jobs/" + guided.data.id)).data.clip.originalRefModel, originalRefModel);
    const normal = await call("/api/video/continue", { ...continuation, id: guided.data.id });
    assert.deepEqual(mock.jobs.get(normal.data.id).graph.h3_model, imageGraph.h3_model);
    assert.equal(mock.jobs.get(normal.data.id).graph.h3_ref_image_0, undefined);
    assert.equal((await call("/api/video/continue", { ...continuation, originalRefModel: "missing" })).status, 400);
    const child = await call("/api/video/continue", { ...continuation, id: clean.data.id });
    assert.equal(mock.jobs.get(child.data.id).graph.h3_loras, undefined);
    const sibling = await call("/api/video/continue", continuation);
    assert.deepEqual(mock.jobs.get(sibling.data.id).graph.h3_loras, extended.h3_loras);
    assert.equal((await call("/api/video/continue", { ...continuation, loras: [{ enabled: true, name: "missing", strength: 1 }] })).status, 400);
    assert.equal(extended.h3_continue.inputs.context_frames, 39);
    assert.deepEqual(extended.h3_continue.inputs.previous_latent, ["h3_load_state", 0]);
    assert.match(extended.h3_load_state.inputs.state_filename, new RegExp(image.data.id.replaceAll("-", "")));
    assert.deepEqual(extended.h3_trim.inputs.timing, ["h3_continue", 1]);
    assert.deepEqual(extended.processed.inputs.images, ["h3_trim", 0]);
    assert.deepEqual(extended.processed.inputs.audio, ["h3_trim", 1]);
    assert.deepEqual(extended.h3_save_state.inputs.latent, ["h3_sample", 1]);
    assert.deepEqual(extended.h3_decode.inputs.samples, ["h3_unload_model", 0]);
    await call("/api/cancel", { id: extension.data.id });
    assert.equal((await call("/api/video/continue", { ...continuation, id: extension.data.id })).status, 404);
    const textSettings = { ...values({ mode: "t2va", refmod, refmodStrength: 0.4 }), panel: "video", source: "unused.png" };
    const text = await call("/api/generate", textSettings); assert.equal(text.status, 200);
    const textGraph = mock.jobs.get(text.data.id).graph;
    assert.equal(textGraph.source, undefined);
    for (const [graph, strength] of [[imageGraph, 0.65], [textGraph, 0.4]]) {
      assert.equal(graph.h3_refmod.inputs.mod_1, refmod);
      assert.equal(graph.h3_refmod.inputs.strength_1, strength);
      assert.equal(graph.h3_refmod.inputs.components_1, "Visual");
      assert.deepEqual(graph.h3_refmod_apply.inputs.conditioning, ["h3_conditioning", 0]);
      assert.deepEqual(graph.h3_refmod_apply.inputs.mods, ["h3_refmod", 0]);
      assert.deepEqual(graph.h3_continue.inputs.positive, ["h3_refmod_apply", 0]);
      assert.deepEqual(graph.h3_unload_encoder.inputs.conditioning, ["h3_continue", 0]);
      assert.deepEqual(graph.h3_guider.inputs.conditioning, ["h3_unload_encoder", 0]);
      assert.deepEqual(graph.h3_sample.inputs.latent_image, ["h3_conditioning", 1]);
    }
    await call("/api/cancel", { id: text.data.id });
    const bypass = await call("/api/generate", { ...textSettings, refmodStrength: 0 });
    assert.equal(bypass.status, 200);
    const withoutRefmod = mock.jobs.get(bypass.data.id);
    assert.equal(withoutRefmod.graph.h3_refmod, undefined);
    assert.deepEqual(withoutRefmod.graph.h3_continue.inputs.positive, ["h3_conditioning", 0]);
    withoutRefmod.status = "approval";
    const bypassPath = `/api/jobs/${bypass.data.id}`;
    const review = (await call(bypassPath)).data;
    assert.equal((await call("/api/decision", { id: bypass.data.id, requestId: review.approval.request_id, decision: "accept" })).status, 200);
    assert.equal((await call(bypassPath)).data.canContinueVideo, true);
    assert.equal((await call("/api/video/continue", { ...continuation, id: bypass.data.id, originalRefModel })).status, 400);
    const bypassExtension = await call("/api/video/continue", { ...continuation, id: bypass.data.id, unloadH3: false });
    assert.equal(bypassExtension.status, 200, JSON.stringify(bypassExtension.data));
    const bypassGraph = mock.jobs.get(bypassExtension.data.id).graph;
    assert.equal(bypassGraph.h3_refmod, undefined);
    assert.ok(!bypassGraph.h3_unload_model && bypassGraph.h3_unload_encoder);
    assert.equal(bypassGraph.h3_continue.inputs.model_id, withoutRefmod.graph.h3_continue.inputs.model_id);
    assert.deepEqual(bypassGraph.h3_continue.inputs.previous_latent, ["h3_load_state", 0]);
    assert.deepEqual(bypassGraph.h3_save_state.inputs.latent, ["h3_sample", 1]);
    await call("/api/cancel", { id: bypassExtension.data.id });
    mock.setNodeError("ArcshiftH3LoadAVState", 404);
    const older = await call("/api/generate", textSettings);
    assert.equal(older.status, 200);
    assert.equal(mock.jobs.get(older.data.id).graph.h3_save_state, undefined);
    assert.equal((await call("/api/video/continue", continuation)).status, 400);
    await call("/api/cancel", { id: older.data.id });
    assert.equal((await call("/api/generate", { ...textSettings, refmod: "Voice" })).status, 400);
    assert.equal((await call("/api/generate", { ...textSettings, refmodStrength: 1.1 })).status, 400);
    mock.uploads.set(uploaded.name, makePng(320, 480));
    assert.equal((await call("/api/video/continue", { ...continuation, originalRefModel })).status, 400);
    assert.equal((await call("/api/generate", { ...values(), panel: "video", source: uploaded.name })).status, 400);
  } finally { app.close(); app.closeAllConnections(); for (const socket of mock.sockets) socket.destroy(); mock.server.close(); mock.server.closeAllConnections(); }
});

test("Video Enhance prefers the bundled node and passes settings for a configured local server", async () => {
  const lmStudio = createServer((request, response) => {
    assert.equal(request.url, "/api/v1/models");
    response.end(JSON.stringify({ models: [
      { key: "other-endpoint-vision", type: "llm", capabilities: { vision: true } },
      { key: "text-only", type: "llm", capabilities: { vision: false } },
      { key: "embedding", type: "embedding" },
    ] }));
  });
  const mock = createMockComfy({ bundledVideoEnhance: true });
  lmStudio.listen(0, "127.0.0.1"); await once(lmStudio, "listening");
  mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
  const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}` });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  const port = lmStudio.address().port;
  try {
    const models = await (await fetch(`${origin}/api/video/vision-models?host=127.0.0.1&port=${port}`)).json();
    assert.deepEqual(models, { models: ["other-endpoint-vision", "text-only"], visionModels: ["other-endpoint-vision"],
      temperatureSupported: true, connectionOptionsSupported: true });
    const invalid = await (await fetch(`${origin}/api/video/vision-models?host=example.com&port=${port}`)).json();
    assert.match(invalid.modelError, /LM Studio host/);
    const settings = { ...values({ mode: "t2va", enhanceTextEnabled: true }), panel: "video",
      lm: { host: "127.0.0.1", port, maxTokens: 200, draftModel: "draft", seed: 56,
        randomSeed: false, reasoningTag: "analysis", unloadLlm: false, unloadComfyModels: false } };
    const generate = (overrides) => fetch(origin + "/api/generate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...settings, ...overrides }),
    });
    const response = await generate();
    assert.equal(response.status, 200, await response.clone().text());
    const job = await response.json();
    assert.equal(job.lmSeed, 56);
    const enhance = mock.jobs.get(job.id).graph.h3_enhance;
    assert.equal(enhance.class_type, VIDEO_ENHANCE_NODE);
    assert.ok(!mock.calls.some((call) => call.path.endsWith("LMStudioVideoPrompt")));
    assert.deepEqual(enhance.inputs, {
      model: "other-endpoint-vision", prompt: settings.prompt, system_prompt: VIDEO_ENHANCE_INSTRUCTIONS.t2va,
      temperature: VIDEO_DEFAULTS.enhanceTemperature, ip: "127.0.0.1", port, max_tokens: 200,
      draft_model: "draft", seed: 56, reasoning_tag: "analysis", unload_llm: false, unload_comfy_models: false,
    });
    const textJob = await generate({ enhanceModel: "text-only" });
    assert.equal(textJob.status, 200, await textJob.clone().text());
    assert.equal(mock.jobs.get((await textJob.json()).id).graph.h3_enhance.inputs.model, "text-only");
    const reference = await fetch(origin + "/api/post-upload?kind=image&panel=video&purpose=enhance", {
      method: "POST", headers: { "Content-Type": "image/png" }, body: imageBytes,
    }).then((response) => response.json());
    const graphFor = async (overrides) => {
      const result = await generate({ enhanceModel: "text-only", ...overrides });
      assert.equal(result.status, 200, await result.clone().text());
      return mock.jobs.get((await result.json()).id).graph;
    };
    const text = await graphFor({ enhanceReference: reference.name });
    assert.equal(text.h3_enhance_reference, undefined);
    assert.equal(text.h3_enhance.inputs.reference_image, undefined);
    const imageSettings = { mode: "i2va", enhanceEnabled: true, source: reference.name, sourceType: "temp", enhanceUseFirstFrame: true };
    const image = await graphFor(imageSettings);
    assert.deepEqual(image.h3_conditioning.inputs.first_frame, ["h3_first_frame", 0]);
    assert.equal(image.h3_enhance.inputs.image, undefined);
    assert.equal((await generate({ ...imageSettings, enhanceModel: "text-only", prompt: "" })).status, 400);
    const vision = await graphFor({ ...imageSettings, enhanceModel: "other-endpoint-vision", prompt: "" });
    assert.deepEqual(vision.h3_enhance.inputs.image, ["h3_first_frame", 0]);
    const uploaded = await fetch(origin + "/api/post-upload?kind=image&panel=video&purpose=reference", {
      method: "POST", headers: { "Content-Type": "image/png" }, body: makePng(320, 480),
    }).then((response) => response.json());
    const refSettings = { mode: "ref2va", enhanceRefEnabled: true, references: [{ kind: "image", name: uploaded.name }] };
    const ref = await graphFor({ ...imageSettings, ...refSettings });
    assert.equal(ref.h3_enhance.inputs.model, "text-only");
    assert.equal(ref.h3_enhance.inputs.image, undefined);
    assert.deepEqual(ref.h3_conditioning.inputs["ref_images.ref_image_0"], ["h3_ref_image_0", 0]);
    const refVision = { ...refSettings, enhanceModel: "other-endpoint-vision" };
    assert.equal((await graphFor(refVision)).h3_enhance.inputs.image, undefined);
    const guided = await graphFor({ ...imageSettings, ...refVision });
    assert.deepEqual(guided.h3_enhance.inputs.image, ["h3_first_frame", 0]);
    assert.deepEqual(guided.h3_first_guide.inputs.image, guided.h3_enhance.inputs.image);
    assert.deepEqual(guided.h3_ref_image_0, ref.h3_ref_image_0);
    mock.jobs.get(job.id).status = "saved";
    for (const enhanceModel of models.models) {
      const result = await fetch(origin + "/api/video/continue", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: job.id, prompt: "Turn.", duration: 3, enhance: { enabled: true, enhanceModel, lm: settings.lm } }),
      });
      assert.equal(result.status, 200, await result.clone().text());
      const graph = mock.jobs.get((await result.json()).id).graph;
      assert.equal(!!graph.h3_enhance_frame, enhanceModel !== "text-only");
      assert.equal(!!graph.h3_enhance.inputs.image, enhanceModel !== "text-only");
    }
  } finally {
    for (const socket of mock.sockets) socket.destroy();
    await Promise.all([app, mock.server, lmStudio].map((server) => {
      const closed = once(server, "close"); server.close(); server.closeAllConnections(); return closed;
    }));
  }
});

test("Framefield Enhance sends optional visual context without changing either video mode's inputs", async () => {
  const models = ["preferred-vision", "other-vision"];
  const mock = createMockComfy({ videoVisionModels: models });
  mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
  const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}` });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  const generate = (settings) => fetch(origin + "/api/generate", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings),
  });
  try {
    assert.deepEqual(await (await fetch(origin + "/api/video/vision-models")).json(), { models, visionModels: models, temperatureSupported: true });
    const upload = (bytes) => fetch(origin + "/api/post-upload?kind=image&panel=video", { method: "POST", headers: { "Content-Type": "image/png" }, body: bytes }).then((response) => response.json());
    const uploaded = await upload(imageBytes);
    assert.equal(uploaded.type, "temp");
    const settings = { ...values({ prompt: "", enhanceEnabled: true, enhanceUseFirstFrame: undefined }), panel: "video", source: uploaded.name, sourceType: uploaded.type, enhanceSystemPrompt: "Write two seconds of natural movement." };
    const enhanced = await generate(settings);
    assert.equal(enhanced.status, 200, await enhanced.clone().text());
    const graph = mock.jobs.get((await enhanced.json()).id).graph;
    assert.deepEqual(graph.source, { class_type: "WebcamCapture", inputs: { image: `${uploaded.name} [temp]`, width: 0, height: 0, capture_on_queue: false } });
    assert.equal(mock.calls.find((call) => call.path === "/upload/image").upload.type, "temp");
    assert.ok(mock.calls.filter((call) => call.path === "/view").every((call) => call.query.type === "temp"));
    assert.deepEqual(graph.h3_enhance, { class_type: VIDEO_ENHANCE_NODE, inputs: {
      image: ["h3_first_frame", 0], model: models[0], prompt: "", system_prompt: settings.enhanceSystemPrompt, temperature: VIDEO_DEFAULTS.enhanceTemperature,
    } });
    assert.deepEqual(graph.h3_conditioning.inputs.prompt, ["h3_enhance", 0]);
    assert.deepEqual(graph["47"].inputs.enhanced_prompt, ["h3_enhance", 0]);
    assert.deepEqual(graph.h3_conditioning.inputs.first_frame, graph.h3_enhance.inputs.image);
    assert.equal((await generate({ ...settings, enhanceModel: "text-only" })).status, 400);
    assert.equal((await generate({ ...settings, enhanceSystemPrompt: " " })).status, 400);
    assert.equal((await generate({ ...settings, enhanceUseFirstFrame: false })).status, 400);
    assert.equal((await generate({ ...settings, enhanceUseFirstFrame: "false" })).status, 400);
    const textSettings = { ...settings, mode: "t2va", enhanceTextEnabled: true, enhanceSystemPrompt: undefined };
    assert.equal((await generate(textSettings)).status, 400);
    const beforeText = mock.calls.length;
    const t2va = await generate({ ...textSettings, prompt: "A paper boat drifts by.", enhanceTemperature: 0.25 });
    assert.equal(t2va.status, 200, await t2va.clone().text());
    const textGraph = mock.jobs.get((await t2va.json()).id).graph;
    assert.equal(textGraph.source, undefined);
    assert.equal(textGraph.h3_conditioning.inputs.first_frame, undefined);
    assert.deepEqual(textGraph.h3_conditioning.inputs.prompt, ["h3_enhance", 0]);
    assert.equal(textGraph.h3_enhance.inputs.image, undefined);
    assert.equal(textGraph.h3_enhance.inputs.prompt, "A paper boat drifts by.");
    assert.equal(textGraph.h3_enhance.inputs.temperature, 0.25);
    assert.match(textGraph.h3_enhance.inputs.system_prompt, /text-to-video/);
    assert.ok(!mock.calls.slice(beforeText).some((call) => call.path === "/view" || call.path === "/upload/image"));
    assert.equal((await generate({ ...settings, enhanceTemperature: -1 })).status, 400);
    const withoutTemperature = buildVideoPrompt(values({ mode: "t2va", enhanceTextEnabled: true, enhanceModel: models[0] }), {
      ...CATALOG, videoEnhanceModels: models, nodes: [...CATALOG.nodes, VIDEO_ENHANCE_NODE],
    }).prompt;
    assert.equal(withoutTemperature.h3_enhance.inputs.temperature, undefined);

    const reference = await upload(makePng(640, 320));
    for (const enhanceUseFirstFrame of [true, false]) {
      const before = mock.calls.length;
      const image = await generate({ ...settings, prompt: "Wave slowly.", enhanceUseFirstFrame, enhanceReference: reference.name });
      assert.equal(image.status, 200, await image.clone().text());
      const graph = mock.jobs.get((await image.json()).id).graph;
      assert.equal(graph.h3_enhance_reference, undefined);
      assert.equal(graph.h3_enhance.inputs.reference_image, undefined);
      assert.deepEqual(graph.h3_enhance.inputs.image, enhanceUseFirstFrame ? ["h3_first_frame", 0] : undefined);
      assert.deepEqual(graph.h3_conditioning.inputs.first_frame, ["h3_first_frame", 0]);
      assert.deepEqual(mock.calls.slice(before).filter((call) => call.path === "/view").map((call) => call.query.filename), [uploaded.name]);
    }
    const prompt = 'She holds this pose, then whispers "Hola."';
    const withReference = await generate({ ...textSettings, prompt, enhanceReference: reference.name });
    assert.equal(withReference.status, 200, await withReference.clone().text());
    const refGraph = mock.jobs.get((await withReference.json()).id).graph;
    assert.deepEqual(refGraph.h3_enhance_reference, { class_type: "WebcamCapture", inputs: { image: `${reference.name} [temp]`, width: 0, height: 0, capture_on_queue: false } });
    assert.deepEqual(refGraph.h3_enhance.inputs.reference_image, ["h3_enhance_reference", 0]);
    assert.equal(refGraph.h3_enhance.inputs.prompt, prompt);
    assert.equal(refGraph.h3_enhance.inputs.system_prompt, textGraph.h3_enhance.inputs.system_prompt);
    assert.equal(refGraph.h3_conditioning.inputs.first_frame, undefined);
    assert.equal((await generate({ ...textSettings, enhanceReference: reference.name })).status, 400);
    assert.equal((await generate({ ...textSettings, prompt, enhanceReference: "../other.png" })).status, 400);
    mock.uploads.set(reference.name, makePng(320, 640));
    assert.equal((await generate({ ...textSettings, prompt, enhanceReference: reference.name })).status, 400);
    models.length = 0;
    const missing = await generate(settings);
    assert.equal(missing.status, 400); assert.match((await missing.json()).error, /language model/);
    const before = mock.calls.length;
    for (const overrides of [{ enhanceEnabled: false }, { mode: "t2va" }]) {
      const manual = await generate({ ...settings, ...overrides, prompt: "Manual motion.", enhanceReference: "../unused.png" });
      assert.equal(manual.status, 200, await manual.clone().text());
      const manualGraph = mock.jobs.get((await manual.json()).id).graph;
      assert.equal(manualGraph.h3_conditioning.inputs.prompt, "Manual motion.");
      assert.equal(manualGraph.h3_enhance, undefined);
      assert.equal(manualGraph.h3_enhance_reference, undefined);
    }
    assert.ok(!mock.calls.slice(before).some((call) => call.path.endsWith(VIDEO_ENHANCE_NODE)));
    mock.setNodeError(VIDEO_ENHANCE_NODE, 200);
    const unavailable = await fetch(origin + "/api/video/vision-models");
    assert.equal(unavailable.status, 502);
    assert.match((await unavailable.json()).error, /Start Arcshift\.bat/);
  } finally { app.close(); app.closeAllConnections(); for (const socket of mock.sockets) socket.destroy(); mock.server.close(); mock.server.closeAllConnections(); }
});
