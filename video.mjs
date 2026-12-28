import { readFileSync } from "node:fs";
import { DEFAULTS, InputError, number, choice, file, seed, text, boolean, lmNodeOptions } from "./workflow.mjs";
import { videoDimensions, videoFrames, extensionFrames, MAX_VIDEO_SECONDS, VIDEO_CONTEXTS, maxExtension, REFERENCE_LIMITS, REFERENCE_QUALITIES, referenceTags, promptReferenceTags, videoEnhanceSetting } from "./public/video-size.js";
import { saveVideoInputs, AUDIO_CLASSES, enhanceAudio } from "./video-output.mjs";
import { REFMOD_DEFAULTS, applyVisualRefmod } from "./refmod-library.mjs";
import { inputAssetReference } from "./images.mjs";
import { AUDIO_INPUT, POST_INPUT } from "./post.mjs";

const workflow = JSON.parse(readFileSync(new URL("./workflows/MiniMax H3.json", import.meta.url), "utf8"));
export const VIDEO_ENHANCE_NODE = "ArcshiftVideoEnhance";
export const VIDEO_ENHANCE_INSTRUCTIONS = {
  i2va: "Write one concise MiniMax H3 image-to-video prompt in English. If a first frame is supplied, begin there and preserve its visible subjects, appearance, setting and framing unless the direction calls for a change. Describe subject and camera movement in temporal order. Include sound or dialogue where appropriate and preserve quoted dialogue verbatim in its original language. If no direction is supplied, propose natural motion that fits the image. Return only the video prompt.",
  t2va: "Write one concise MiniMax H3 text-to-video prompt in English based on the supplied direction. Establish the subjects, setting and framing, then describe the action and camera movement in temporal order. Keep the user's requested details. Include sound or dialogue where appropriate and preserve quoted dialogue verbatim in its original language. Return only the video prompt.",
  ref2va: "Write one concise MiniMax H3 video prompt in English. Keep every reference tag such as <Picture 1>, <Video 1> and <Audio 1> exactly as written, associated with its subject or action. Describe camera, motion and sound in temporal order. Preserve dialogue verbatim. Return only the prompt.",
};
export const VIDEO_DEFAULTS = {
  prompt: "", ...workflow.defaults, ...REFMOD_DEFAULTS, animationDraftId: "", loras: [],
  refModel: "", refImageSize: "match", enhanceRefEnabled: false, characterProfileId: "", characterFirstFrame: false,
  enhanceEnabled: false, enhanceUseFirstFrame: true, enhanceTextEnabled: false, enhanceModel: "", enhancePreset: "", enhanceTemperature: 0.7,
  lm: { host: "127.0.0.1", port: 1234, maxTokens: 768, draftModel: "", reasoningTag: DEFAULTS.lm.reasoningTag,
    seed: DEFAULTS.lm.seed, randomSeed: true, unloadLlm: true, unloadComfyModels: true },
};
export const VIDEO_CLASSES = ["UNETLoader", "CLIPLoader", "VAELoader", "LoraLoader", "LTX_lora_loader", "H3AdaLNLoRAFix", "H3SLAAttention", "MiniMaxLowVRAMAttention", "MiniMaxChunkFeedForward", "H3MiniMaxCache", "MiniMaxH3ImageToVideo", "BasicGuider", "BasicScheduler", "KSamplerSelect", "RandomNoise", "SamplerCustomAdvanced", "VAEDecode", "VAEDecodeAudio", "WebcamCapture", "ImageScale", "CreateVideo", "ArcshiftVideoApproval", "SaveVideo"];
export const VIDEO_CONTINUATION_CLASSES = ["ArcshiftH3LoadAVState", "ArcshiftH3ContinueAV", "ArcshiftH3TrimContinuation", "ArcshiftH3SaveAVState"];
export const DEROPE_CLASSES = ["H3JerkOracle", "H3TimeSmear", "H3V2VInit", "H3InjectSchedule", "H3ExactRecover", "H3AudioSmear", "VAEEncode", "VAEEncodeAudio"];
export const VIDEO_OPTIONAL_CLASSES = [...VIDEO_CONTINUATION_CLASSES, "MiniMaxH3ReferenceToVideo", "ArcshiftH3VideoReference", "ArcshiftH3MaskedContext", "ArcshiftH3RenderSequence", "ArcshiftH3ImportClip", "ArcshiftH3UnloadTextEncoder", "ArcshiftH3UnloadModel", "ArcshiftH3SamplingHeadroom",
  "MiniMaxH3AddGuide", "CheckpointLoaderSimple", "CLIPTextEncode", "SAM3_Detect", "ArcshiftH3Identity", "ArcshiftH3EncoderHeadroom",
  "LatentUpscaleModelLoader", "MiniMaxH3LatentUpscaleWithModel", "ArcshiftH3TakeTiming", "ArcshiftH3DialoguePreview",
  ...DEROPE_CLASSES, "RIFE VFI", "ArcshiftH3RifeTiming", "ArcshiftLastVideoFrame", "ArcshiftSaveEnhancedAudio", ...AUDIO_CLASSES];

export function buildSoundtrack(settings, catalog, original) {
  if (!original || original.type !== "output" || !/\.mp4$/i.test(original.filename)) throw new InputError("Choose an approved H3 video.");
  const usedSeed = seed(0, true, "Effects seed");
  const graph = {};
  const video = enhanceAudio(graph, catalog, { filename: original.filename, subfolder: original.subfolder || "" }, settings, usedSeed);
  graph["47"] = { class_type: "ArcshiftVideoApproval", inputs: { video } };
  graph["69"] = { class_type: "ArcshiftSaveEnhancedAudio", inputs: { video: ["47", 0], filename_prefix: "EnhancedAudio", metadata: true } };
  return { ...checkedVideo(graph, catalog, usedSeed), originalVideo: original };
}

const CONTEXT_FRAMES = 39;
const STATE_PREFIX = "arcshift-h3";
const LEGACY_STATE_PREFIX = "workflow-studio-h3";

// ComfyUI reports wall time between node transitions. The first sampler tick
// includes any weight transfers and the first step, which we cannot separate.
const editPhases = {
  track: "Tracking", sam: "Tracking", target: "Tracking", tracking_size: "Tracking",
  tracks: "Masks", area: "Masks", tight: "Masks", mask: "Masks", grey: "Masks", masked: "Masks",
  vision: "Descriptions", describe: "Descriptions", describe_shots: "Descriptions", shots: "Descriptions",
  reference: "References", encoder: "References", encode: "Encoding", slice: "Encoding", context: "Encoding",
  model: "Loading H3", h3_loras: "Loading H3", h3_headroom: "Loading H3", h3_sparse: "Loading H3",
  h3_unload_encoder: "Memory", h3_unload_model: "Memory",
  sample: "H3 startup + step 1", decode: "Decode", decode_audio: "Decode", trim: "Decode",
  segment: "Assembly", edit_segment: "Assembly", assemble: "Assembly", assembled: "Assembly", composite: "Assembly", end: "Assembly",
};

export function trackVideoTime(state, type, data, now, edit = false) {
  if (type === "execution_start") {
    state.phase = "Setup";
    state.phaseStart = now;
    state.phases = {};
    return;
  }
  if (!state.phase) return;
  let next;
  if (type === "executing") {
    const node = edit && data.node != null ? String(data.node).split(".").at(-1) : data.node;
    if (node != null && String(node) !== "47") {
      if (edit) next = editPhases[node.replace(/^describe_\d+$/, "describe")] ?? "Setup";
      else if (node === "h3_sample") next = "Sampler startup + step 1";
      else if (node === "h3_unload_encoder") next = "Encoder unload";
      else if (node === "h3_unload_model") next = "H3 unload";
      else if (/^h3_(conditioning|ref|enhance|first_frame|last_frame)/.test(node)) next = "Conditioning";
      else if (/^h3_(load_state|continue)/.test(node)) next = "Context";
      else if (/^h3_(decode|audio|trim)/.test(node)) next = "Decode";
      else if (node === "h3_save_state") next = "State";
      else if (/^h3_(upscale|derope|rife)/.test(node)) next = "Finishing";
      else if (node === "processed" || node === "69") next = "Output";
      else next = "Setup";
    }
  } else if (type === "progress" && data.value >= 1 && (edit
    ? String(data.node ?? state.node).split(".").at(-1) === "sample"
    : (data.node ?? state.node) === "h3_sample")) {
    next = "Remaining steps";
  } else if (!["execution_success", "execution_error", "execution_interrupted"].includes(type)) return;
  if (next === state.phase) return;
  const elapsed = Math.max(0, now - state.phaseStart);
  if (elapsed) state.phases[state.phase] = (state.phases[state.phase] ?? 0) + elapsed;
  state.phaseStart = now;
  state.phase = next;
}

export function continuationSource(record) {
  const graph = record?.prompt?.[2];
  const savedVideo = record?.outputs?.["69"]?.images?.some((item) => item?.type === "output" && /\.mp4$/i.test(item.filename));
  const approval = graph?.["47"]?.class_type;
  if (record?.status?.status_str !== "success" || !savedVideo ||
    !["ArcshiftVideoApproval", "FramefieldVideoApproval", "LMStudioVideoApproval"].includes(approval)
    || ![STATE_PREFIX, LEGACY_STATE_PREFIX].includes(graph?.h3_save_state?.inputs?.filename_prefix)) return null;
  const message = record.outputs.h3_save_state?.text?.[0];
  const checkpoint = typeof message === "string" && message.match(/^Saved H3 candidate: ((?:arcshift|workflow-studio)-h3_\d{8}_\d{6}_[a-f0-9]{32}\.safetensors)$/)?.[1];
  if (!checkpoint) return null;
  try {
    const profile = JSON.parse(graph.h3_continue.inputs.model_id);
    const previous = graph.h3_load_state?.inputs.state_filename;
    // Keep the I2VA still separate from the immutable AV chain label.
    const still = !profile.references && (graph.h3_conditioning?.inputs.first_frame ? graph.source : graph.h3_ref_image_0);
    const image = still?.inputs?.image;
    const type = still?.class_type === "WebcamCapture" ? "temp" : "input";
    const name = type === "temp" ? image?.replace(/ \[temp\]$/, "") : image;
    const originalImage = inputAssetReference(name) ? { name, type } : null;
    // The state label belongs to the whole cut. Inherit the actual stack from this shot.
    const loras = previous ? JSON.parse(graph.h3_loras?.inputs.stack_data ?? "[]")
      .filter((item) => item.on).map((item) => ({ name: item.lora, strength: item.str, enabled: true })) : profile.loras;
    const frames = graph.h3_conditioning?.inputs.length ?? graph.h3_continue.inputs.length;
    const trim = previous ? graph.h3_continue.inputs.context_frames : 0;
    return typeof profile?.model === "string" && Number.isInteger(frames) && frames > trim
      ? { checkpoint, profile, loras, previous, frames, trim, blend: graph.h3_continue.inputs.transition === "blend",
        ...(originalImage && { originalImage }), ...(originalImage && previous && { originalRefModel: graph.h3_model.inputs.unet_name }) } : null;
  } catch { return null; }
}

export function buildSequencePrompt(sources, catalog) {
  if (!catalog.nodes.includes("ArcshiftH3RenderSequence")) throw new InputError("Restart ComfyUI through Arcshift to render sequences.");
  const { vae, audioVae } = sources[0].profile;
  const clips = sources.map(({ checkpoint, previous, trim, blend }, index) => {
    if (index && previous !== sources[index - 1].checkpoint) throw new InputError("The clips are not consecutive.");
    return { checkpoint, trim, blend: !!index && blend };
  });
  return { prompt: {
    h3_vae: { class_type: "VAELoader", inputs: { vae_name: file(vae, catalog.vaes, "H3 video VAE") } },
    h3_audio_vae: { class_type: "VAELoader", inputs: { vae_name: file(audioVae, catalog.audioVaes, "H3 audio VAE") } },
    "69": { class_type: "ArcshiftH3RenderSequence", inputs: { vae: ["h3_vae", 0], audio_vae: ["h3_audio_vae", 0],
      clips: JSON.stringify(clips), filename_prefix: "VideoSequence", metadata: true } },
  } };
}

export function buildVideoImport(settings, catalog, asset, end, frames) {
  if (!catalog.nodes.includes("ArcshiftH3ImportClip")) throw new InputError("Restart ComfyUI through Arcshift to import clips.");
  if (!inputAssetReference(asset.name, POST_INPUT) || asset.mediaType !== "video") throw new InputError("Choose a video to import.");
  number(frames, "Clip length", 39, 379, true);
  if (frames % 17 !== 5) throw new InputError("Choose a valid H3 clip length.");
  number(end, "End time", frames / 24, 86400);
  // Validate exactly the same profile that will be used to continue this clip.
  const { prompt: graph } = buildVideoPrompt({ ...settings, mode: "t2va", prompt: "Import clip", duration: 2,
    enhanceTextEnabled: false }, catalog);
  if (!graph.h3_continue) throw new InputError("Import requires the H3 continuation nodes.");
  const { model_id } = graph.h3_continue.inputs;
  const { width, height } = graph.h3_conditioning.inputs;
  return { prompt: {
    h3_vae: graph.h3_vae, h3_audio_vae: graph.h3_audio_vae, source: { class_type: "LoadVideo", inputs: { file: asset.name } },
    h3_continue: { class_type: "ArcshiftH3ImportClip", inputs: { model_id, width, height, end, length: frames,
      video: ["source", 0], vae: ["h3_vae", 0], audio_vae: ["h3_audio_vae", 0] } },
    h3_save_state: { class_type: "ArcshiftH3SaveAVState", inputs: { latent: ["h3_continue", 0], timing: ["h3_continue", 1], filename_prefix: STATE_PREFIX } },
    h3_decode: { class_type: "VAEDecode", inputs: { samples: ["h3_continue", 0], vae: ["h3_vae", 0] } },
    h3_audio: { class_type: "VAEDecodeAudio", inputs: { samples: ["h3_continue", 0], vae: ["h3_audio_vae", 0] } },
    h3_trim: graph.h3_trim, processed: graph.processed, "47": graph["47"], "69": graph["69"],
  } };
}

export function videoReferences(items) {
  if (!Array.isArray(items) || !items.length) throw new InputError("Attach at least one reference.");
  const counts = { image: 0, video: 0, audio: 0 };
  return items.map((item) => {
    const kind = choice(item?.kind, Object.keys(REFERENCE_LIMITS), "Reference type");
    if (++counts[kind] > REFERENCE_LIMITS[kind]) throw new InputError(`Too many ${kind} references.`);
    const name = text(item.name, "Reference", 1024);
    if (!inputAssetReference(name, { video: POST_INPUT, audio: AUDIO_INPUT }[kind]) || (kind === "video" && name.endsWith(".png"))) throw new InputError("Attach the reference again.");
    // Keep default references byte-compatible with the model_id of saved continuations.
    const ref = { kind, name };
    if (kind === "image" && boolean(item.identityOnly ?? false, "Identity only")) ref.identityOnly = true;
    if (kind === "video") {
      ref.soundtrack = boolean(item.soundtrack ?? false, "Use soundtrack");
      const quality = choice(item.quality ?? "native", REFERENCE_QUALITIES, "Reference quality");
      if (quality !== "native") ref.quality = quality;
    }
    return ref;
  });
}

function loadTake(add, take, width, height) {
  add("h3_load_state", "ArcshiftH3LoadAVState", { state_filename: take.checkpoint });
  add("h3_take_timing", "ArcshiftH3TakeTiming", { latent: ["h3_load_state", 0], trim: take.trim, width, height });
}

function deropeTarget(add, take, width, height) {
  const samples = ["h3_load_state", 0], vae = ["h3_vae", 0];
  add("h3_derope_map", "H3JerkOracle", { samples, length: take.frames, q: 0.75, d_max: 2, ramp: true, preset: "custom" });
  add("h3_derope_decode", "VAEDecode", { samples, vae });
  add("h3_derope_size", "ImageScale", { image: ["h3_derope_decode", 0], width, height, upscale_method: "lanczos", crop: "disabled" });
  add("h3_derope_stretch", "H3TimeSmear", { images: ["h3_derope_size", 0], dilation: 2, hold_map: ["h3_derope_map", 0], expand_to_end: true });
  const hold_map = ["h3_derope_stretch", 1];
  add("h3_derope_video", "VAEEncode", { pixels: ["h3_derope_stretch", 0], vae });
  add("h3_derope_sound", "H3AudioSmear", { audio: ["h3_audio", 0], hold_map, fps: 24 });
  add("h3_derope_encode", "VAEEncodeAudio", { audio: ["h3_derope_sound", 0], vae: ["h3_audio_vae", 0] });
  add("h3_derope_init", "H3V2VInit", { samples: ["h3_derope_video", 0], audio_latent: ["h3_derope_encode", 0] });
  return ["h3_derope_init", 0];
}

export function buildVideoFinish(take, finish, catalog) {
  const mode = choice(finish.method, ["upscale", "derope", "rife"], "Finishing method");
  const base = take.profile;
  if (mode === "rife") {
    choice(finish.fps, [48, 60], "RIFE frame rate");
    const graph = {};
    const add = (id, class_type, inputs) => { graph[id] = { class_type, inputs }; };
    add("h3_vae", "VAELoader", { vae_name: file(base.vae, catalog.vaes, "H3 video VAE") });
    add("h3_audio_vae", "VAELoader", { vae_name: file(base.audioVae, catalog.audioVaes, "H3 audio VAE") });
    loadTake(add, take, base.width, base.height);
    add("h3_audio", "VAEDecodeAudio", { samples: ["h3_load_state", 0], vae: ["h3_audio_vae", 0] });
    videoOutput(add, ["h3_load_state", 0], ["h3_take_timing", 0], finish);
    return checkedVideo(graph, catalog);
  }
  const settings = { ...VIDEO_DEFAULTS, ...base, mode: base.references || take.originalRefModel ? "ref2va" : "t2va",
    ...originalReference(take, take.originalRefModel),
    unloadTextEncoder: finish.unloadTextEncoder ?? VIDEO_DEFAULTS.unloadTextEncoder,
    unloadH3: finish.unloadH3 ?? VIDEO_DEFAULTS.unloadH3,
    prompt: finish.prompt, width: finish.width, height: finish.height, steps: finish.steps, sampler: finish.sampler,
    scheduler: finish.scheduler, loras: finish.loras, randomSeed: finish.seed == null, seed: finish.seed };
  return buildVideoPrompt(settings, catalog, null, null, "", { take, finish, originalImage: take.originalRefModel && take.originalImage });
}

export function originalReference(source, refModel) {
  if (!refModel) return {};
  if (!source.originalImage || source.profile.references) throw new InputError("Choose a clip with an original I2VA image.");
  return { refModel, references: [{ kind: "image", name: source.originalImage.name }] };
}

export function videoPromptText(value, references) {
  const prompt = text(value, "Prompt");
  if (references) {
    const tags = new Set(referenceTags(references).flat());
    const missing = promptReferenceTags(prompt).find((tag) => !tags.has(tag));
    if (missing) throw new InputError(`No reference is assigned to ${missing}. Check the tags in your prompt.`);
  }
  return prompt;
}

export function applyH3Sparse(graph, model, ratio) {
  const sparsity = number(ratio, "Sparse ratio", 0, 0.95);
  if (!sparsity) return model;
  graph.h3_sparse = { class_type: "H3SLAAttention", inputs: { model, ...workflow.patches.sparse, sparsity_ratio: sparsity } };
  return ["h3_sparse", 0];
}

export function applyH3Loras(graph, model, loras) {
  if (loras.some((lora) => lora.on)) {
    graph.h3_loras = { class_type: "LTX_lora_loader", inputs: { model, mode: workflow.patches.loraMode, stack_data: JSON.stringify(loras) } };
    model = ["h3_loras", 0];
  }
  graph.h3_lora_fix = { class_type: "H3AdaLNLoRAFix", inputs: { model, mode: workflow.patches.loraFix } };
  return ["h3_lora_fix", 0];
}

export function videoLoras(stack, catalog) {
  if (!Array.isArray(stack) || stack.length > 64) throw new InputError("The list supports up to 64 LoRAs.");
  return stack.map((lora) => {
    if (!lora || typeof lora !== "object") throw new InputError("Invalid LoRA.");
    const enabled = boolean(lora.enabled, "LoRA");
    return { on: enabled, lora: enabled ? file(lora.name, catalog.loras, "H3 LoRA") : text(lora.name, "LoRA", 1000), str: number(lora.strength, "LoRA strength", -100, 100), v: 1, a: 1, t: 1 };
  });
}

export function buildVideoPrompt(settings, catalog, asset = null, enhanceReference = null, checkpoint = "", options = {}) {
  const { take, finish } = options;
  const derope = finish?.method === "derope";
  const mode = choice(settings.mode, ["i2va", "t2va", "ref2va"], "Video mode");
  const references = mode === "ref2va" ? videoReferences(settings.references) : null;
  choice(settings.scaleMode, ["mp", "dimensions"], "Scale mode");
  const prompt = videoPromptText(settings.prompt, references);
  const enhance = settings[videoEnhanceSetting(settings)] === true;
  const sendFrame = enhance && boolean(settings.enhanceUseFirstFrame ?? true, "Send input image to LM Studio");
  if (!(sendFrame && mode === "i2va") && !prompt.trim()) throw new InputError("Describe the video you want to generate.");
  if (mode === "i2va" && !inputAssetReference(asset?.name)) throw new InputError("Attach a first-frame image for I2VA.");
  const firstFrame = mode === "i2va" || (references && !checkpoint && !take && !options.dialogue) ? asset : null;
  if (firstFrame && !inputAssetReference(firstFrame.name)) throw new InputError("Attach a valid first frame.");
  if (settings.scaleMode === "mp") {
    number(settings.megapixels, "Megapixels", 0.1, 16);
    if (!firstFrame) { number(settings.width, "Canvas width", 32, 4096, true); number(settings.height, "Canvas height", 32, 4096, true); }
  }
  const dimensions = videoDimensions(settings, firstFrame);
  if (!dimensions) throw new InputError("Choose a valid video size.");
  const { width, height } = dimensions;
  number(width, "Video width", 32, 4096, true); number(height, "Video height", 32, 4096, true);
  if (width % 32 || height % 32 || width * height > 16_000_000) throw new InputError("H3 dimensions must use a 32-pixel grid, up to 16 MP.");
  const contextFrames = options.contextFrames ?? CONTEXT_FRAMES;
  if (!VIDEO_CONTEXTS.includes(contextFrames)) throw new InputError("Select an available context length.");
  const transition = choice(options.transition ?? "native", ["native", "lock", "blend"], "Continuation method");
  const maxDuration = checkpoint ? maxExtension(contextFrames) : MAX_VIDEO_SECONDS;
  const duration = number(settings.duration, checkpoint ? "Extension length" : "Video length", 1, maxDuration, true);
  const length = take ? take.frames : checkpoint ? extensionFrames(duration, contextFrames) : videoFrames(duration);
  const usedSeed = seed(settings.seed, settings.randomSeed, "Noise seed"), graph = {};
  const add = (id, class_type, inputs) => { graph[id] = { class_type, inputs }; };
  const loadTemporaryImage = (id, name) => add(id, "WebcamCapture", { image: `${name} [temp]`, width: 0, height: 0, capture_on_queue: false });
  const modelName = references ? file(settings.refModel || settings.model, catalog.refModels ?? catalog.models, "H3 reference model")
    : file(settings.model, catalog.models, "H3 model");
  add("h3_model", "UNETLoader", { unet_name: modelName, weight_dtype: "default" });
  add("h3_clip", "CLIPLoader", { clip_name: file(settings.textEncoder, catalog.textEncoders, "H3 text encoder"), type: "minimax", device: "default" });
  add("h3_vae", "VAELoader", { vae_name: file(settings.vae, catalog.vaes, "H3 video VAE") });
  add("h3_audio_vae", "VAELoader", { vae_name: file(settings.audioVae, catalog.audioVaes, "H3 audio VAE") });
  let model = applyH3Sparse(graph, ["h3_model", 0], settings.sparseRatio);
  if (boolean(settings.lowVram, "Low VRAM")) {
    add("h3_low_attention", "MiniMaxLowVRAMAttention", { model, ...workflow.patches.lowAttention });
    add("h3_low_ff", "MiniMaxChunkFeedForward", { model: ["h3_low_attention", 0], ...workflow.patches.lowFeedForward }); model = ["h3_low_ff", 0];
  }
  if (boolean(settings.h3Cache, "H3 cache")) { add("h3_cache", "H3MiniMaxCache", { model, ...workflow.patches.cache }); model = ["h3_cache", 0]; }
  const loras = videoLoras(settings.loras, catalog);
  model = applyH3Loras(graph, model, loras);
  const conditioning = { clip: ["h3_clip", 0], vae: ["h3_vae", 0], prompt, width, height, length };
  if (firstFrame) {
    // WebcamCapture loads an existing still without enumerating ComfyUI's input folder.
    if (asset.type === "temp") loadTemporaryImage("source", asset.name);
    else add("source", "LoadImage", { image: asset.name });
    add("h3_first_frame", "ImageScale", { image: ["source", 0], width, height, upscale_method: "lanczos", crop: "center" });
    if (!references) conditioning.first_frame = ["h3_first_frame", 0];
    if (!references && options.lastFrame) {
      const last = options.lastFrame;
      if (!inputAssetReference(last.name)) throw new InputError("Attach a valid last frame.");
      if (last.type === "temp") loadTemporaryImage("h3_last_frame", last.name);
      else add("h3_last_frame", "LoadImage", { image: last.name });
      conditioning.last_frame = ["h3_last_frame", 0];
    }
  }
  if (references) {
    conditioning.audio_vae = ["h3_audio_vae", 0];
    conditioning.ref_image_size = choice(settings.refImageSize, ["match", "max"], "Reference size");
    if (!settings.lowVram && references.some(({ kind }) => kind === "video") && catalog.nodes.includes("ArcshiftH3EncoderHeadroom")) {
      add("h3_encoder_headroom", "ArcshiftH3EncoderHeadroom", { clip: conditioning.clip, vae: conditioning.vae, audio_vae: conditioning.audio_vae });
      conditioning.clip = ["h3_encoder_headroom", 0];
    }
    const index = { image: 0, video: 0, audio: 0 };
    if (references.some((ref) => ref.identityOnly)) {
      if (!catalog.maskModels?.length) throw new InputError("Install SAM3 or turn off Identity only.");
      const ckpt_name = file(settings.identityModel ?? catalog.maskModels[0], catalog.maskModels, "Identity only SAM3 model");
      add("h3_identity_sam", "CheckpointLoaderSimple", { ckpt_name });
      add("h3_identity_text", "CLIPTextEncode", { clip: ["h3_identity_sam", 1], text: "person" });
    }
    for (const { kind, name, soundtrack, quality, identityOnly } of references) {
      const i = index[kind]++, id = `h3_ref_${kind}_${i}`;
      if (kind === "video") {
        if (quality && !catalog.referenceQualities?.includes(quality)) throw new InputError("Restart ComfyUI through Arcshift to change reference quality.");
        add(id + "_load", "LoadVideo", { file: name });
        add(id, "ArcshiftH3VideoReference", { video: [id + "_load", 0], length, soundtrack, ...(quality && { quality }) });
        if (soundtrack) conditioning[`ref_video_audios.ref_video_audio_${i}`] = [id, 1];
      } else if (identityOnly) {
        const image = [id + "_load", 0], model = ["h3_identity_sam", 0];
        add(id + "_load", "LoadImage", { image: name });
        add(id + "_detect", "SAM3_Detect", { model, image, conditioning: ["h3_identity_text", 0], threshold: 0.35, refine_iterations: 2, individual_masks: true });
        add(id, "ArcshiftH3Identity", { image, masks: [id + "_detect", 0], model, clip: ["h3_identity_sam", 1] });
      } else if (kind === "image" && options.originalImage?.type === "temp") loadTemporaryImage(id, name);
      else if (kind === "image") add(id, "LoadImage", { image: name });
      else add(id, "LoadAudio", { audio: name });
      conditioning[`ref_${kind}s.ref_${kind}_${i}`] = [id, 0];
    }
  }
  if (enhance) {
    const model = choice(settings.enhanceModel, catalog.videoEnhanceModels || [], "Enhance model");
    const system_prompt = text(settings.enhanceSystemPrompt ?? VIDEO_ENHANCE_INSTRUCTIONS[mode], "Enhance system prompt");
    if (!system_prompt.trim()) throw new InputError("Select an Enhance system prompt.");
    const inputs = { model, prompt, system_prompt };
    if (catalog.videoEnhanceTemperature) inputs.temperature = number(settings.enhanceTemperature ?? VIDEO_DEFAULTS.enhanceTemperature, "Enhance temperature", 0, 1);
    if (catalog.videoEnhanceConnection) Object.assign(inputs, lmNodeOptions({ ...VIDEO_DEFAULTS.lm, ...settings.lm }));
    if (sendFrame && checkpoint && options.previousVideo) {
      const { filename, subfolder = "" } = options.previousVideo;
      add("h3_enhance_frame", "ArcshiftLastVideoFrame", { filename, subfolder });
      inputs.image = ["h3_enhance_frame", 0];
      inputs.system_prompt += "\nThe image shows the final frame of the previous clip. Continue the action from that moment. Preserve all reference tags exactly.";
    } else if (sendFrame && firstFrame) {
      inputs.image = ["h3_first_frame", 0];
      if (references) inputs.system_prompt += "\nThe image is the opening frame, separate from the numbered references. Preserve all reference tags exactly.";
    }
    if (mode === "t2va" && enhanceReference) {
      loadTemporaryImage("h3_enhance_reference", enhanceReference.name);
      inputs.reference_image = ["h3_enhance_reference", 0];
    }
    add("h3_enhance", VIDEO_ENHANCE_NODE, inputs);
    conditioning.prompt = ["h3_enhance", 0];
  }
  add("h3_conditioning", references ? "MiniMaxH3ReferenceToVideo" : "MiniMaxH3ImageToVideo", conditioning);
  let positive = applyVisualRefmod(graph, settings, catalog, ["h3_conditioning", 0], "h3");
  let target = ["h3_conditioning", 1];
  if (references && firstFrame) {
    add("h3_first_guide", "MiniMaxH3AddGuide", { positive, latent: target, vae: ["h3_vae", 0], image: ["h3_first_frame", 0], frame_idx: 0 });
    positive = ["h3_first_guide", 0];
  }
  const canCapture = !take && !options.dialogue && length >= CONTEXT_FRAMES && VIDEO_CONTINUATION_CLASSES.every((name) => catalog.nodes.includes(name));
  if (checkpoint && !canCapture) throw new InputError("Continuing this clip requires the H3 continuation nodes.");
  const steps = number(settings.steps, "Steps", 1, 10000, true);
  const scheduler = choice(settings.scheduler, catalog.schedulers, "Scheduler");
  const sampler = choice(settings.sampler, catalog.samplers, "Sampler");
  if (take) {
    if (width < take.profile.width || height < take.profile.height || (!derope && width * height === take.profile.width * take.profile.height)) {
      throw new InputError("Choose a larger canvas for the latent upscaler.");
    }
    loadTake(add, take, width, height);
    if (derope) target = deropeTarget(add, take, width, height);
    else {
      add("h3_upscale_loader", "LatentUpscaleModelLoader", { model_name: file(finish.upscaler, catalog.latentUpscalers ?? [], "H3 latent upscaler") });
      add("h3_upscale", "MiniMaxH3LatentUpscaleWithModel", { model: ["h3_upscale_loader", 0], samples: ["h3_load_state", 0], width, height });
      target = ["h3_upscale", 0];
    }
  } else if (canCapture) {
    const refmod = graph.h3_refmod?.inputs;
    const profile = {
      width, height, scaleMode: "dimensions", model: options.originalImage ? settings.model : modelName, textEncoder: graph.h3_clip.inputs.clip_name,
      vae: graph.h3_vae.inputs.vae_name, audioVae: graph.h3_audio_vae.inputs.vae_name, steps, sampler, scheduler,
      sparseRatio: settings.sparseRatio, lowVram: settings.lowVram, h3Cache: settings.h3Cache,
      // Keep the original chain label byte-compatible for AV context and sequence rendering.
      loras: options.chainLoras ?? loras.filter((lora) => lora.on).map((lora) => ({ name: lora.lora, enabled: true, strength: lora.str })),
      ...(refmod && { refmod: refmod.mod_1, refmodStrength: refmod.strength_1 }),
      ...(references && !options.originalImage && { references, refImageSize: conditioning.ref_image_size }),
      ...(graph.h3_identity_sam && { identityModel: graph.h3_identity_sam.inputs.ckpt_name }),
    };
    const context = { positive, target_latent: target, context_frames: contextFrames, model_id: JSON.stringify(profile) };
    if (checkpoint) {
      add("h3_load_state", "ArcshiftH3LoadAVState", { state_filename: checkpoint });
      context.previous_latent = ["h3_load_state", 0];
    }
    const masked = checkpoint && transition !== "native";
    if (masked) context.transition = transition;
    add("h3_continue", masked ? "ArcshiftH3MaskedContext" : "ArcshiftH3ContinueAV", context);
    if (masked) target = ["h3_continue", 2];
    positive = ["h3_continue", 0];
  }
  // Memory policy can change between takes without changing the saved model_id.
  if (boolean(settings.unloadTextEncoder ?? VIDEO_DEFAULTS.unloadTextEncoder, "Unload text encoder")
      && catalog.nodes.includes("ArcshiftH3UnloadTextEncoder")) {
    add("h3_unload_encoder", "ArcshiftH3UnloadTextEncoder", { clip: ["h3_clip", 0], conditioning: positive });
    positive = ["h3_unload_encoder", 0];
  }
  if (!settings.lowVram && catalog.nodes.includes("ArcshiftH3SamplingHeadroom")) {
    add("h3_headroom", "ArcshiftH3SamplingHeadroom", { model });
    model = ["h3_headroom", 0];
  }
  add("h3_guider", "BasicGuider", { model, conditioning: positive });
  if (derope) add("h3_scheduler", "H3InjectSchedule", { model, scheduler: choice(scheduler, catalog.deropeSchedulers, "Derope scheduler"),
    total_steps: number(steps, "Derope steps", 4, 100, true), inject: number(finish.denoise, "Injection", 0.05, 1), preset: "custom" });
  else add("h3_scheduler", "BasicScheduler", { model, scheduler, steps, denoise: take ? number(finish.denoise, "Denoise", 0.01, 1) : 1 });
  add("h3_sampler", "KSamplerSelect", { sampler_name: sampler });
  add("h3_noise", "RandomNoise", { noise_seed: usedSeed });
  add("h3_sample", "SamplerCustomAdvanced", { noise: ["h3_noise", 0], guider: ["h3_guider", 0], sampler: ["h3_sampler", 0], sigmas: ["h3_scheduler", 0], latent_image: target });
  const sampled = ["h3_sample", 1];
  const keepAudio = derope || (take && boolean(finish.keepAudio, "Keep audio"));
  let video = sampled, sound = keepAudio ? ["h3_load_state", 0] : sampled;
  if (boolean(settings.unloadH3 ?? VIDEO_DEFAULTS.unloadH3, "Unload H3 model")
      && catalog.nodes.includes("ArcshiftH3UnloadModel")) {
    const inputs = { model, samples: sampled };
    // Derope needs the original audio as a sampler input, so it must decode first.
    if (keepAudio && !derope) inputs.original_audio = sound;
    add("h3_unload_model", "ArcshiftH3UnloadModel", inputs);
    video = ["h3_unload_model", 0];
    if (!derope) sound = ["h3_unload_model", 1];
  }
  add("h3_audio", "VAEDecodeAudio", { samples: sound, vae: ["h3_audio_vae", 0] });
  if (options.dialogue) {
    add("69", "ArcshiftH3DialoguePreview", { audio: ["h3_audio", 0] });
    return checkedVideo(graph, catalog, usedSeed);
  }
  videoOutput(add, video, take ? ["h3_take_timing", 0] : canCapture ? ["h3_continue", 1] : null, finish);
  if (enhance) graph["47"].inputs.enhanced_prompt = ["h3_enhance", 0];
  if (canCapture) add("h3_save_state", "ArcshiftH3SaveAVState", { latent: sampled, timing: ["h3_continue", 1], filename_prefix: STATE_PREFIX });
  return checkedVideo(graph, catalog, usedSeed);
}

function videoOutput(add, samples, timing, finish) {
  add("h3_decode", "VAEDecode", { samples, vae: ["h3_vae", 0] });
  let images = ["h3_decode", 0], audio = ["h3_audio", 0];
  if (finish?.method === "derope") {
    add("h3_derope_recover", "H3ExactRecover", { images, hold_map: ["h3_derope_stretch", 1] });
    images = ["h3_derope_recover", 0];
  }
  if (timing) {
    add("h3_trim", "ArcshiftH3TrimContinuation", { images, audio, timing });
    images = ["h3_trim", 0]; audio = ["h3_trim", 1];
  }
  const fps = choice(finish?.fps ?? 24, [24, 48, 60], "Output frame rate");
  if (fps > 24) {
    add("h3_rife", "RIFE VFI", { frames: images, ckpt_name: "rife49.pth", multiplier: fps === 48 ? 2 : 5,
      clear_cache_after_n_frames: 10, fast_mode: true, ensemble: false, scale_factor: 1, dtype: "float32", torch_compile: false, batch_size: 1 });
    add("h3_rife_timing", "ArcshiftH3RifeTiming", { images: ["h3_rife", 0], timing, fps });
    images = ["h3_rife_timing", 0];
  }
  add("processed", "CreateVideo", { images, audio, fps, bit_depth: 8, color_space: "sRGB" });
  add("47", "ArcshiftVideoApproval", { video: ["processed", 0] });
  add("69", "SaveVideo", saveVideoInputs(["47", 0], finish ? "VideoFinish" : "VideoGeneration"));
}

function checkedVideo(graph, catalog, usedSeed) {
  const missing = [...new Set(Object.values(graph).map((node) => node.class_type))].filter((name) => !catalog.nodes.includes(name));
  if (missing.length) throw new InputError(`Missing ComfyUI nodes: ${missing.join(", ")}.`);
  if (graph.h3_rife && !catalog.rife) throw new InputError("RIFE VFI with rife49.pth is required for interpolation.");
  return { prompt: graph, seed: usedSeed };
}
