import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { buildPostPrompt, POST_DEFAULTS, postAsset, COLOR_FIELDS, UPSCALE_SCALES } from "../post.mjs";
import { FINISH_FIELDS, FINISH_PRESETS } from "../workflow.mjs";
import { captureSavedImage } from "../saved-images.mjs";
import { createApp } from "../server.mjs";
import { CATALOG, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";
import { GRADE_PRESETS, compileGrade, paintGrade } from "../public/color-suite.js";
import { optimizeNote, resetPostSettings } from "../public/post-media.js";

test("Reset only clears shared effects and settings for the current medium", () => {
  const original = structuredClone(POST_DEFAULTS.post);
  Object.assign(original.effects, { enhanceAudio: true, colors: true, watermark: true });
  original.audioDescription = "rain";
  original.colors.exposure = 1;
  const imageReset = resetPostSettings(original, POST_DEFAULTS.post);
  assert.equal(imageReset.audioDescription, "rain");
  assert.equal(imageReset.effects.enhanceAudio, true);
  assert.equal(imageReset.effects.watermark, false);
  assert.equal(imageReset.colors.exposure, 0);
  const videoReset = resetPostSettings({ ...original, mediaType: "video" }, POST_DEFAULTS.post);
  assert.equal(videoReset.effects.colors, true);
  assert.equal(videoReset.colors.exposure, 1);
  assert.equal(videoReset.audioDescription, "");
  assert.equal(videoReset.effects.enhanceAudio, false);
});

const imageBytes = makePng(321, 481), image = postAsset(imageBytes, "image");
const videoBytes = Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex"), video = postAsset(videoBytes, "video");
const values = (operation, mediaType = "image") => {
  const post = { ...structuredClone(POST_DEFAULTS.post), operation, mediaType, randomSeed: false };
  post.finish.randomSeed = false;
  return { post };
};
const suite = (effects, mediaType = "image") => {
  const { post } = values("upscale", mediaType);
  delete post.operation;
  post.effects = effects;
  return { post };
};
const oneNode = (graph, classType) => {
  const nodes = Object.entries(graph).filter(([, node]) => node.class_type === classType);
  assert.equal(nodes.length, 1, `Expected one ${classType} node`);
  const [[id, { inputs }]] = nodes;
  return { id, inputs };
};

test("Optimize encodes once at the selected quality and saves the reviewed video streams", () => {
  const catalog = { ...CATALOG, optimize: true };
  const settings = suite({ optimize: true }, "video");
  assert.equal(POST_DEFAULTS.post.effects.optimize, false);
  assert.throws(() => buildPostPrompt(suite({ optimize: true }), catalog, image), /require a video/);
  assert.throws(() => buildPostPrompt(settings, CATALOG, video), /Restart ComfyUI/);
  for (const [preset, crf] of Object.entries({ Quality: 16, Balanced: 20, Compact: 24 })) {
    settings.post.optimizePreset = preset;
    const graph = buildPostPrompt(settings, catalog, video).prompt;
    assert.deepEqual(graph["47"].inputs, { video: ["source", 0], optimize_crf: crf, source_bytes: videoBytes.length });
    assert.equal(graph.video_effects, undefined);
    assert.equal(graph["69"].inputs["format.codec.encoding"], "auto");
    assert.equal(graph["69"].inputs["format.codec.encoding.crf"], undefined);
  }
  settings.post.optimizePreset = "unknown";
  assert.throws(() => buildPostPrompt(settings, catalog, video), /Optimization preset/);
  const stacked = suite({ filmGrain: true, transitions: true, optimize: true }, "video");
  const full = { ...catalog, nodes: [...catalog.nodes, "ArcshiftVideoEffects"], transitions: true };
  const build = () => buildPostPrompt(stacked, full, video).prompt;
  assert.equal(build().video_effects.inputs.optimize_crf, 16);
  stacked.post.effects.downgrade = true;
  const separate = build();
  assert.equal(separate.video_effects.inputs.optimize_crf, undefined);
  assert.equal(separate.transitions.inputs.optimize_crf, 16);
  stacked.post.effects.optimize = false;
  assert.equal(build()["69"].inputs["format.codec.encoding.crf"], 10);
  assert.equal(build()["47"].inputs.optimize_crf, undefined);
  assert.equal(optimizeNote({}), "");
  assert.match(optimizeNote({ source_bytes: 4096, optimized_bytes: 1024 }), /75% smaller/);
  assert.match(optimizeNote({ source_bytes: 4096, optimized_bytes: 6144 }), /50% larger/);
});

test("Enhance audio feeds the shared video review, alone or before visual effects", () => {
  const catalog = { ...CATALOG, nodes: [...CATALOG.nodes, "ArcshiftEnhanceVideoAudio", "ArcshiftVideoEffects"] };
  const settings = suite({ enhanceAudio: true }, "video");
  settings.post.audioLevel = 0;
  settings.post.audioDescription = "Private sound prompt";
  const graph = buildPostPrompt(settings, catalog, video).prompt;
  assert.deepEqual(graph.enhance_audio.inputs.video, ["source", 0]);
  assert.equal(graph.enhance_audio.inputs.level, 0);
  const saved = captureSavedImage("post", POST_DEFAULTS, settings, { prompt: graph }, { seed: 42 }, false);
  assert.equal(saved.settings.post.audioDescription, undefined);
  assert.equal(saved.settings.post.seed, 42);
  assert.deepEqual(graph["47"].inputs.video, ["enhance_audio", 0]);
  assert.deepEqual(graph["69"].inputs.video, ["47", 0]);
  settings.post.effects.deflicker = true;
  const stack = buildPostPrompt(settings, catalog, video).prompt;
  assert.deepEqual(stack.video_effects.inputs.video, ["enhance_audio", 0]);
  assert.deepEqual(stack["47"].inputs.video, ["video_effects", 0]);
  assert.throws(() => buildPostPrompt(suite({ enhanceAudio: true }), catalog, image), /require a video/);
  settings.post.audioLevel = 101;
  assert.throws(() => buildPostPrompt(settings, catalog, video), /level/);
});

test("watermark is last, shares the video pass when possible and requires a valid logo", () => {
  const catalog = { ...CATALOG, nodes: [...CATALOG.nodes, "ArcshiftVideoEffects", "ArcshiftImageWatermark"] };
  const settings = suite({ watermark: true });
  const still = buildPostPrompt(settings, catalog, image, image).prompt;
  assert.deepEqual(still["47"].inputs.images, ["watermark", 0]);
  assert.deepEqual(still.watermark.inputs, { image: ["alpha", 0], logo: ["logo", 0], position: "bottom-right", size: 15, offset: 0 });
  assert.deepEqual(still.logo.inputs.alpha, ["logo_source", 1]);
  const clip = suite({ filmGrain: true, watermark: true }, "video");
  clip.post.watermarkOffset = 32;
  const fused = buildPostPrompt(clip, catalog, video, image).prompt;
  assert.equal(fused.video_effects.inputs.offset, 32);
  assert.deepEqual(fused.video_effects.inputs.logo, ["logo", 0]);
  assert.deepEqual(fused["47"].inputs.video, ["video_effects", 0]);
  clip.post.effects.downgrade = true;
  const separate = buildPostPrompt(clip, catalog, video, image).prompt;
  assert.deepEqual(separate.watermark.inputs.video, ["processed", 0]);
  assert.equal(separate.watermark.inputs.offset, 32);
  settings.post.watermarkOffset = 101;
  assert.throws(() => buildPostPrompt(settings, catalog, image, image), /Watermark offset/);
  settings.post.watermarkOffset = 0;
  assert.deepEqual(separate["47"].inputs.video, ["watermark", 0]);
  assert.throws(() => buildPostPrompt(settings, catalog, image, video), /watermark image/);
  settings.post.watermarkSize = 101;
  assert.throws(() => buildPostPrompt(settings, catalog, image, image), /Watermark width/);
});

test("Color Suite uses the preview grade throughout the video and skips the selected frame time", () => {
  const catalog = { ...CATALOG, colorSuite: true, transitions: true, nodes: [...CATALOG.nodes, "ArcshiftVideoEffects"] };
  const settings = suite({ colorSuite: true }, "video");
  const build = () => buildPostPrompt(settings, catalog, video).prompt;
  assert.throws(() => buildPostPrompt(suite({ colorSuite: true }), catalog, image), /require a video/);
  assert.throws(() => buildPostPrompt(settings, CATALOG, video), /Restart ComfyUI/);
  const source = { width: 2, height: 1, data: Uint8ClampedArray.of(71, 33, 184, 255, 246, 198, 12, 255) };
  const result = structuredClone(source);
  paintGrade(source, result, GRADE_PRESETS.Original);
  assert.deepEqual(result, source);
  for (const [name, grade] of Object.entries(GRADE_PRESETS)) {
    settings.post.grade = structuredClone(grade);
    if (name === "Original") {
      assert.throws(build, /color preset/);
      continue;
    }
    const graph = build();
    assert.deepEqual(graph["47"].inputs.video, ["video_effects", 0]);
    assert.deepEqual(JSON.parse(graph.video_effects.inputs.color_grade), compileGrade(grade));
  }
  paintGrade(source, result, GRADE_PRESETS.Noir);
  assert.equal(result.data[0], result.data[2]);
  assert.notDeepEqual(result, source);
  Object.assign(settings.post.effects, { filmGrain: true, transitions: true });
  const { inputs } = oneNode(build(), "ArcshiftVideoEffects");
  assert.ok(inputs.color_grade && inputs.grain && inputs.start_seconds);
  settings.post.grade.exposure = 10;
  assert.throws(build, /Exposure/);
});

test("start and end transitions are independent and run after the last visual effect", () => {
  const catalog = { ...CATALOG, nodes: [...CATALOG.nodes, "ArcshiftVideoEffects", "ArcshiftImageWatermark"], transitions: true };
  const settings = suite({ transitions: true }, "video");
  const post = settings.post;
  const build = () => buildPostPrompt(settings, catalog, video, image).prompt;
  assert.throws(() => buildPostPrompt(suite({ transitions: true }), catalog, image), /require a video/);
  assert.throws(() => buildPostPrompt(settings, CATALOG, video), /Restart ComfyUI/);
  Object.assign(post, { startMode: "both", startSeconds: 2.5, startBlack: 85, endMode: "off" });
  const graph = build();
  assert.deepEqual(graph["47"].inputs.video, ["transitions", 0]);
  assert.deepEqual(graph.transitions.inputs, {
    video: ["source", 0], deflicker: 0, fps: 0, shutter: 0, grain: 0, seed: 0,
    start_seconds: 2.5, start_black: 85, start_blur: 60,
  });
  for (const [key, value] of Object.entries({ startSeconds: 0, startBlack: 101, startBlur: -1, startMode: "unknown" })) {
    assert.throws(() => buildPostPrompt({ post: { ...post, [key]: value } }, catalog, video), /start/);
  }
  post.startMode = "off";
  assert.throws(build, /Choose a start or end/);
  post.endMode = "blur";
  post.effects.filmGrain = true;
  const fused = oneNode(build(), "ArcshiftVideoEffects").inputs;
  assert.equal(fused.end_blur, 60);
  assert.equal(fused.end_black, undefined);
  post.effects.downgrade = true;
  const stack = build();
  assert.deepEqual(stack.processed.inputs.video, ["video_effects", 0]);
  assert.deepEqual(stack.transitions.inputs.video, ["processed", 0]);
  post.effects.watermark = true;
  const marked = build();
  assert.equal(marked.watermark.inputs.end_blur, 60);
  assert.deepEqual(marked["47"].inputs.video, ["watermark", 0]);
});

test("video effects work independently and together without an upscaler", () => {
  const catalog = { ...CATALOG, nodes: [...CATALOG.nodes, "ArcshiftVideoEffects"], rife: true };
  const effects = { deflicker: true, interpolation: true, motionBlur: true, filmGrain: true };
  const settings = suite(effects, "video");
  Object.assign(settings.post, { targetFps: 60, seed: 4821, shutterAngle: 90 });
  const graph = buildPostPrompt(settings, catalog, video).prompt;
  assert.deepEqual(graph.video_effects.inputs, { video: ["source", 0], deflicker: 60, fps: 60, shutter: 90, grain: 20, seed: 4821 });
  assert.deepEqual(graph["47"].inputs.video, ["video_effects", 0]);
  assert.equal(graph.upscale, undefined);
  for (const [effect, key] of Object.entries({ deflicker: "deflicker", interpolation: "fps", motionBlur: "shutter", filmGrain: "grain" })) {
    const single = suite({ [effect]: true }, "video");
    const inputs = buildPostPrompt(single, { ...catalog, rife: key === "fps" }, video).prompt.video_effects.inputs;
    for (const control of ["deflicker", "fps", "shutter", "grain"]) assert.equal(inputs[control] > 0, key === control);
    assert.throws(() => buildPostPrompt(suite({ [effect]: true }), catalog, image), /require a video/);
  }
  assert.throws(() => buildPostPrompt(settings, { ...catalog, rife: false }, video), /RIFE VFI/);
  for (const invalid of [{ targetFps: 80 }, { shutterAngle: -1 }, { grainAmount: 101 }, { deflickerStrength: 1.5 }]) {
    assert.throws(() => buildPostPrompt({ post: { ...settings.post, ...invalid } }, catalog, video));
  }
});

test("the image suite chains all selected effects from the original alpha to a single review and save", () => {
  const settings = suite({ upscale: true, colors: true, finish: true, downgrade: true });
  Object.assign(settings.post, { scale: 1.5, seed: 2468, temporalOverlap: 17 });
  Object.assign(settings.post.finish, { warmth: 17, seed: 1357 });
  settings.post.colors.exposure = 0.6;
  const { prompt: graph, seed } = buildPostPrompt(settings, CATALOG, image);
  assert.equal(seed, 2468);
  const alpha = oneNode(graph, "JoinImageWithAlpha");
  assert.deepEqual(alpha.inputs, { image: ["source", 0], alpha: ["source", 1] });
  const upscale = oneNode(graph, "SeedVR2VideoUpscaler");
  assert.deepEqual(upscale.inputs.image, [alpha.id, 0]);
  assert.equal(upscale.inputs.seed, seed);
  assert.equal(upscale.inputs.temporal_overlap, 0);
  const colors = oneNode(graph, "ArcshiftImageProcessing");
  assert.deepEqual(colors.inputs.image, [upscale.id, 0]);
  assert.equal(colors.inputs.exposure, 0.6);
  const finish = oneNode(graph, "ArcshiftPhotoFinish");
  assert.deepEqual(finish.inputs.image, [colors.id, 0]);
  assert.equal(finish.inputs.warmth, 17);
  assert.equal(finish.inputs.seed, 1357);
  const downgrade = oneNode(graph, "ArcshiftLowQualityImage");
  assert.deepEqual(downgrade.inputs.image, [finish.id, 0]);
  assert.equal(downgrade.inputs.seed, seed);
  const review = oneNode(graph, "ArcshiftImageApproval");
  assert.deepEqual(review.inputs.images, [downgrade.id, 0]);
  assert.deepEqual(oneNode(graph, "ArcshiftSaveImageMinimal").inputs.images, [review.id, 0]);
});

test("the video suite restores original audio, FPS and color metadata before the low-quality pass", () => {
  const { prompt: graph } = buildPostPrompt(suite({ upscale: true, downgrade: true }, "video"), CATALOG, video);
  const components = oneNode(graph, "GetVideoComponents");
  const upscale = oneNode(graph, "SeedVR2VideoUpscaler");
  assert.deepEqual(upscale.inputs.image, [components.id, 0]);
  const create = oneNode(graph, "CreateVideo");
  assert.deepEqual(create.inputs, {
    images: [upscale.id, 0], audio: [components.id, 1], fps: [components.id, 2],
    bit_depth: [components.id, 3], color_space: [components.id, 4],
  });
  const downgrade = oneNode(graph, "ArcshiftLowQualityVideo");
  assert.deepEqual(downgrade.inputs.video, [create.id, 0]);
  assert.equal(POST_DEFAULTS.post.look, "Social Media Repost");
  assert.equal(downgrade.inputs.look, "Twitter repost");
  const legacy = suite({ downgrade: true }, "video");
  legacy.post.look = "Twitter repost";
  assert.equal(buildPostPrompt(legacy, CATALOG, video).prompt.processed.inputs.look, downgrade.inputs.look);
  const review = oneNode(graph, "ArcshiftVideoApproval");
  assert.deepEqual(review.inputs.video, [downgrade.id, 0]);
  assert.deepEqual(oneNode(graph, "SaveVideo").inputs.video, [review.id, 0]);
  assert.throws(() => buildPostPrompt(suite({ upscale: true, colors: true }, "video"), CATALOG, video), /Image Processing accepts images/);
  assert.throws(() => buildPostPrompt(suite({ downgrade: true, finish: true }, "video"), CATALOG, video), /Photo Finish accepts images/);
  assert.throws(() => buildPostPrompt(suite({}), CATALOG, image), /effect/i);
  assert.throws(() => buildPostPrompt(suite({ upscale: "true" }), CATALOG, image), /effect/i);
  assert.throws(() => buildPostPrompt(suite({ upscale: true, unknown: true }), CATALOG, image), /effect/i);
});

test("RTX VSR scales video frames without SeedVR2, then restores audio and video metadata", () => {
  const settings = suite({ upscale: true }, "video");
  const catalog = { nodes: CATALOG.nodes.filter((name) => !name.startsWith("SeedVR2")) };
  Object.assign(settings.post, { videoUpscaler: "rtx", scale: 1.75, rtxQuality: "MEDIUM", seed: -1, videoBatch: 3 });
  const { prompt, seed } = buildPostPrompt(settings, catalog, video);
  assert.equal(seed, 0);
  assert.deepEqual(oneNode(prompt, "RTXVideoSuperResolution").inputs, {
    images: ["components", 0], resize_type: "scale by multiplier", "resize_type.scale": 1.75, quality: "MEDIUM",
  });
  assert.deepEqual(oneNode(prompt, "CreateVideo").inputs, {
    images: ["upscale", 0], audio: ["components", 1], fps: ["components", 2], bit_depth: ["components", 3], color_space: ["components", 4],
  });
  assert.deepEqual(prompt["47"].inputs.video, ["processed", 0]);
  assert.deepEqual(prompt["69"].inputs.video, ["47", 0]);
  settings.post.effects.downgrade = true;
  settings.post.seed = 123;
  const combined = buildPostPrompt(settings, catalog, video).prompt;
  assert.deepEqual(combined.processed.inputs.video, ["scaled_video", 0]);
  assert.equal(combined.processed.inputs.seed, 123);
  assert.throws(() => buildPostPrompt(settings, { nodes: [] }, video), /NVIDIA RTX VSR/);
  settings.post.rtxQuality = "invalid";
  assert.throws(() => buildPostPrompt(settings, catalog, video), /RTX VSR quality/);
  settings.post.videoUpscaler = "unknown";
  assert.throws(() => buildPostPrompt(settings, catalog, video), /Video upscaler/);
});

test("Model Upscaler uses only the selected RGB model, scales from verified dimensions and restores the original mask", () => {
  const settings = suite({ upscale: true, colors: true, finish: true });
  Object.assign(settings.post, { imageUpscaler: "model", upscaleModel: "Photo/4xNomos8kHAT-L_otf.pth", scale: 1.5, seed: -1, tileSize: 1 });
  const catalog = { upscaleModels: CATALOG.upscaleModels, nodes: CATALOG.nodes.filter((name) => !name.startsWith("SeedVR2")) };
  const { prompt, seed } = buildPostPrompt(settings, catalog, image);
  assert.equal(seed, settings.post.finish.seed);
  assert.equal(oneNode(prompt, "UpscaleModelLoader").inputs.model_name, "Photo\\4xNomos8kHAT-L_otf.pth");
  assert.deepEqual(oneNode(prompt, "ImageUpscaleWithModel").inputs, { image: ["source", 0], upscale_model: ["upscale_model", 0] });
  assert.deepEqual(oneNode(prompt, "ImageScale").inputs, { image: ["upscale", 0], width: 482, height: 722, upscale_method: "lanczos", crop: "disabled" });
  assert.deepEqual(prompt.alpha.inputs, { image: ["upscale_resize", 0], alpha: ["source", 1] });
  assert.deepEqual(prompt.colors.inputs.image, ["alpha", 0]);
  assert.deepEqual(prompt["48"].inputs.image, ["colors", 0]);
  assert.deepEqual(prompt["47"].inputs.images, ["48", 0]);
  settings.post.effects = { upscale: true };
  settings.post.scale = 4;
  const wide = buildPostPrompt(settings, catalog, { ...image, width: 8192, height: 512 });
  assert.equal(wide.seed, 0);
  assert.equal(wide.prompt.upscale_resize.inputs.width, 16384);
  assert.equal(wide.prompt.upscale_resize.inputs.height, 1024);
  settings.post.effects.downgrade = true;
  settings.post.seed = 246;
  assert.equal(buildPostPrompt(settings, catalog, image).prompt.processed.inputs.seed, 246);
  assert.throws(() => buildPostPrompt(settings, { ...catalog, upscaleModels: [] }, image), /not available/);
  assert.throws(() => buildPostPrompt(settings, { ...catalog, nodes: [] }, image), /UpscaleModelLoader/);
  settings.post.upscaleModel = "../wrong.pth";
  assert.throws(() => buildPostPrompt(settings, catalog, image), /Upscale model/);
  settings.post.imageUpscaler = "rtx";
  assert.throws(() => buildPostPrompt(settings, catalog, image), /Image upscaler/);
  settings.post.mediaType = "video";
  settings.post.tileSize = POST_DEFAULTS.post.tileSize;
  assert.equal(buildPostPrompt(settings, CATALOG, video).prompt.upscale.class_type, "SeedVR2VideoUpscaler");
});

test("legacy image and video settings keep SeedVR2", () => {
  const settings = values("upscale");
  delete settings.post.imageUpscaler;
  settings.post.videoUpscaler = "rtx";
  assert.equal(buildPostPrompt(settings, CATALOG, image).prompt.upscale.class_type, "SeedVR2VideoUpscaler");
  settings.post.mediaType = "video";
  delete settings.post.videoUpscaler;
  assert.equal(buildPostPrompt(settings, CATALOG, video).prompt.upscale.class_type, "SeedVR2VideoUpscaler");
});

test("post graphs support photo finishing, preserve alpha and video audio/FPS, and approve before saving", () => {
  for (const operation of ["upscale", "downgrade", "colors", "finish"]) for (const mediaType of ["image", "video"]) {
    if (["colors", "finish"].includes(operation) && mediaType === "video") continue;
    const settings = values(operation, mediaType), asset = mediaType === "video" ? video : image;
    const { prompt: graph, seed } = buildPostPrompt(settings, CATALOG, asset);
    assert.equal(seed, operation === "colors" ? 0 : operation === "finish" ? settings.post.finish.seed : settings.post.seed);
    assert.equal(graph.source.class_type, mediaType === "video" ? "LoadVideo" : "LoadImage");
    assert.equal(graph["47"].class_type, mediaType === "video" ? "ArcshiftVideoApproval" : "ArcshiftImageApproval");
    assert.equal(graph["69"].class_type, mediaType === "video" ? "SaveVideo" : "ArcshiftSaveImageMinimal");
    assert.deepEqual(graph["69"].inputs[mediaType === "video" ? "video" : "images"], ["47", 0]);
    if (mediaType === "image") assert.equal(graph.alpha.class_type, "JoinImageWithAlpha");
    if (operation === "upscale") {
      assert.equal(graph.upscale.inputs.batch_size, mediaType === "video" ? 5 : 1);
      assert.equal(graph.upscale.inputs.max_resolution, 16384);
      assert.deepEqual(graph.upscale.inputs.resolution, ["upscale_size", 1]);
      assert.deepEqual(graph.source_size.inputs.image, mediaType === "video" ? ["components", 0] : ["alpha", 0]);
      assert.deepEqual(graph.upscale_size.inputs["values.a"], ["source_size", 0]);
      assert.deepEqual(graph.upscale_size.inputs["values.b"], ["source_size", 1]);
      assert.equal(graph.upscale_size.inputs["values.c"], 2);
      assert.equal(graph.upscale_vae.inputs.encode_tiled, true);
      assert.equal(graph.dit.inputs.blocks_to_swap, 36);
      if (mediaType === "video") { assert.deepEqual(graph.processed.inputs.audio, ["components", 1]); assert.deepEqual(graph.processed.inputs.fps, ["components", 2]); assert.deepEqual(graph.processed.inputs.color_space, ["components", 4]); }
    } else if (operation === "downgrade") {
      assert.equal(graph.processed.inputs.effect_strength, 75);
      assert.equal(graph.processed.inputs.blur, 25);
      assert.equal("motion_smearing" in graph.processed.inputs, mediaType === "video");
    } else if (operation === "finish") {
      assert.equal(graph["48"].class_type, "ArcshiftPhotoFinish");
      assert.deepEqual(graph["48"].inputs.image, ["alpha", 0]);
      assert.deepEqual(graph["47"].inputs.images, ["48", 0]);
      for (const { key } of FINISH_FIELDS) assert.equal(graph["48"].inputs[key], settings.post.finish[key]);
    } else for (const field of COLOR_FIELDS) assert.equal(graph.processed.inputs[field.key], field.default);
    for (const node of Object.values(graph)) for (const input of Object.values(node.inputs)) if (Array.isArray(input)) assert.ok(graph[input[0]], `Reference ${input[0]}`);
    assert.ok(!Object.values(graph).some((node) => /Watermark|Compile|FromFolder/.test(node.class_type)));
  }
});

test("post processing rejects stale types, invalid files, oversize images, seeds, models, tiles and batches", () => {
  assert.equal(image.width, 321); assert.equal(image.height, 481);
  assert.throws(() => postAsset(Buffer.from("not a video format"), "video"));
  for (const invalid of [0, 1.3, 4.25, 8, 9, "2", NaN].map((scale) => ({ scale })).concat([{ videoBatch: 6 }, { temporalOverlap: 5 }, { tileOverlap: 1024 }, { tileSize: 65 }, { seed: 2 ** 32 }, { ditModel: "../model" }])) {
    const settings = values("upscale", "video"); Object.assign(settings.post, invalid);
    assert.throws(() => buildPostPrompt(settings, CATALOG, video));
  }
  assert.throws(() => buildPostPrompt(values("colors", "video"), CATALOG, video));
  assert.throws(() => buildPostPrompt(values("finish", "video"), CATALOG, video), /Photo Finish accepts images/);
  const finish = values("finish"); finish.post.finish.warmth = 101;
  assert.throws(() => buildPostPrompt(finish, CATALOG, image), /Warmth/);
  assert.throws(() => buildPostPrompt(values("colors"), CATALOG, video));
  const settings = values("colors"); settings.post.colors.gamma = 0;
  assert.throws(() => buildPostPrompt(settings, CATALOG, image));
  assert.throws(() => buildPostPrompt(values("downgrade"), { ...CATALOG, nodes: [] }, image), /Restart ComfyUI/);
  for (const operation of ["upscale", "downgrade"]) {
    const random = values(operation); random.post.randomSeed = true;
    const a = buildPostPrompt(random, CATALOG, image), b = buildPostPrompt(random, CATALOG, image);
    assert.ok(a.seed >= 0 && a.seed < 2 ** 32); assert.notEqual(a.seed, b.seed);
  }
  for (const scale of UPSCALE_SCALES) {
    const settings = values("upscale"); settings.post.scale = scale;
    assert.equal(buildPostPrompt(settings, CATALOG, image).prompt.upscale_size.inputs["values.c"], scale);
  }
});

test("post API uploads untouched image dimensions and videos, verifies content, supports review, seeking, discard and save", async () => {
  const mock = createMockComfy(); mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
  const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}` }); app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  const call = async (path, data) => {
    const response = await fetch(origin + path, { method: data ? "POST" : "GET", headers: data ? { "Content-Type": "application/json" } : {}, body: data ? JSON.stringify(data) : undefined });
    return { status: response.status, data: await response.json() };
  };
  const upload = async (kind, bytes, mime) => { const response = await fetch(origin + `/api/post-upload?kind=${kind}`, { method: "POST", headers: { "Content-Type": mime }, body: bytes }); assert.equal(response.status, 200, await response.clone().text()); return response.json(); };
  try {
    const bootstrap = await call("/api/bootstrap?panel=post"); assert.equal(bootstrap.data.connectionError, null); assert.deepEqual(bootstrap.data.catalog.ditModels, CATALOG.ditModels);
    assert.deepEqual(bootstrap.data.catalog.upscaleVaes, CATALOG.upscaleVaes); assert.deepEqual(bootstrap.data.catalog.devices, CATALOG.devices);
    assert.deepEqual(bootstrap.data.finishPresets, FINISH_PRESETS);
    assert.deepEqual(bootstrap.data.catalog.rtxDefaults, { strength: 1, image_encoding: "8-bit RGB" });
    assert.deepEqual(bootstrap.data.catalog.upscaleModels, CATALOG.upscaleModels);
    mock.setNodeError("RTXVideoSuperResolution", 404);
    const withoutRtx = (await call("/api/bootstrap?panel=post")).data;
    assert.equal(withoutRtx.connectionError, null);
    assert.ok(!withoutRtx.catalog.nodes.includes("RTXVideoSuperResolution"));
    mock.setNodeError("RTXVideoSuperResolution", null);
    const source = await upload("image", imageBytes, "image/png"); assert.equal(source.width, 321); assert.equal(source.height, 481);
    const first = await call("/api/generate", { ...values("colors"), source: source.name, panel: "post" }); assert.equal(first.status, 200);
    await call("/api/cancel", { id: first.data.id });
    const finish = values("finish"); Object.assign(finish.post.finish, bootstrap.data.finishPresets[1].finish, { seed: 2468 });
    const finished = await call("/api/generate", { ...finish, source: source.name, panel: "post" }); assert.equal(finished.status, 200);
    assert.equal(finished.data.seed, 2468);
    assert.equal(mock.jobs.get(finished.data.id).graph["48"].inputs.warmth, finish.post.finish.warmth);
    await call("/api/cancel", { id: finished.data.id });
    const clip = await upload("video", videoBytes, "video/mp4"); assert.equal(clip.mediaType, "video");
    const promptsBefore = mock.calls.filter(({ path }) => path === "/prompt").length;
    const generated = await call("/api/generate", { ...suite({ upscale: true, downgrade: true }, "video"), source: clip.name, panel: "post" }); assert.equal(generated.status, 200);
    assert.equal(mock.calls.filter(({ path }) => path === "/prompt").length, promptsBefore + 1);
    mock.jobs.get(generated.data.id).status = "approval";
    const review = (await call(`/api/jobs/${generated.data.id}`)).data.approval;
    assert.equal(review.images.length, 1); assert.equal(review.images[0].media_type, "video");
    const range = await fetch(origin + review.images[0].url, { headers: { Range: "bytes=4-11" } }); assert.equal(range.status, 206); assert.equal(range.headers.get("content-range"), `bytes 4-11/${videoBytes.length}`); assert.equal((await range.arrayBuffer()).byteLength, 8);
    assert.equal((await call("/api/decision", { id: generated.data.id, requestId: review.request_id, decision: "accept" })).status, 200);
    const state = (await call(`/api/jobs/${generated.data.id}`)).data; assert.equal(state.status, "saved"); assert.equal(state.images[0].media_type, "video");
    const auto = await call("/api/generate", { ...values("upscale", "video"), source: clip.name, panel: "post", autoApprove: true });
    assert.equal(auto.data.autoApprove, true);
    mock.jobs.get(auto.data.id).status = "approval";
    for (let i = 0; i < 100 && mock.jobs.get(auto.data.id).status !== "saved"; i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal((await call("/api/jobs/" + auto.data.id)).data.status, "saved");
    const denied = await call("/api/generate", { ...values("upscale", "video"), source: clip.name, panel: "post" }); mock.jobs.get(denied.data.id).status = "approval";
    const pending = (await call(`/api/jobs/${denied.data.id}`)).data.approval;
    await call("/api/decision", { id: denied.data.id, requestId: pending.request_id, decision: "deny" }); assert.equal((await call(`/api/jobs/${denied.data.id}`)).data.status, "discarded");
    mock.uploads.set(clip.name, Buffer.from("modified"));
    assert.equal((await call("/api/generate", { ...values("downgrade", "video"), source: clip.name, panel: "post" })).status, 400);
    assert.equal((await call("/api/generate", { ...values("colors"), source: "../movie.mp4", panel: "post" })).status, 400);
    assert.equal((await fetch(origin + "/api/post-upload?kind=video", { method: "POST", headers: { "Content-Type": "video/mp4", Origin: "https://example.com" }, body: videoBytes })).status, 403);
  } finally { app.close(); app.closeAllConnections(); for (const socket of mock.sockets) socket.destroy(); mock.server.close(); mock.server.closeAllConnections(); }
});
