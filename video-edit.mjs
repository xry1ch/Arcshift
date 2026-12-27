import { createHash, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { boolean, choice, file, InputError, number, text } from "./workflow.mjs";
import { saveVideoInputs } from "./video-output.mjs";
import { applyH3Loras, applyH3Sparse, videoLoras, VIDEO_DEFAULTS } from "./video.mjs";

// Adapted from D3voz/OpenJutsu's Simple, Advanced and Object workflows (see workflows/OpenJutsu-LICENSE.txt).
const template = JSON.parse(readFileSync(new URL("./workflows/Video Edit.json", import.meta.url), "utf8"));
const detectionIntervals = { fast: 8, balanced: 4, quality: 2, maximum: 1 };
const segmentSizes = [15, 12, 10, 8, 6];

export const VIDEO_EDIT_DEFAULTS = {
  mode: "swap", prompt: "", target: "", characterProfileId: "", resolution: "480p",
  keepOriginalDetail: true, protectFaces: false, maskUpscale: false, rtxQuality: "HIGH",
  start: 0, duration: 6, segmentSeconds: 15, steps: 20, seed: 0, randomSeed: true, loras: [], sparseRatio: VIDEO_DEFAULTS.sparseRatio, margin: 40,
  model: "", textEncoder: "", vae: "", audioVae: "", vision: "", sam: "", trackingSpeed: "balanced",
};

const filename = name => name.split(/[\\/]/).at(-1);
export const videoEditPatterns = {
  model: /ref2va/i,
  textEncoder: /(?:qwen.*32b.*(?:h3|minimax)|(?:h3|minimax).*32b)/i,
  vae: /h3.*video.*vae/i,
  audioVae: /h3.*audio.*vae/i,
  vision: /qwen3.?vl.*(?:8b|4b)|gemma.?4.*e2b/i,
  sam: /sam3[._-]?1/i,
};
export function videoEditCatalog(nodes, { models, vaes, textEncoders }, options) {
  function matching(names, pattern, preferred) {
    return names.filter(name => pattern.test(filename(name)))
      .sort((a, b) => Number(preferred.test(filename(b))) - Number(preferred.test(filename(a))));
  }
  const choices = {
    model: matching(models, videoEditPatterns.model, /pruned/i),
    textEncoder: matching(textEncoders, videoEditPatterns.textEncoder, /int4|awq/i),
    vae: matching(vaes, videoEditPatterns.vae, /int8/i),
    audioVae: matching(vaes, videoEditPatterns.audioVae, /fp32/i),
    vision: matching(textEncoders, videoEditPatterns.vision, /8b.*int8/i),
    sam: matching(options("CheckpointLoaderSimple", "ckpt_name"), videoEditPatterns.sam, /multiplex/i),
  };
  const loras = options("LoraLoaderModelOnly", "lora_name");
  const attention = options("ModelAttentionBackend", "attention").includes("comfy kitchen attention");
  const h3Detail = ["ArcshiftH3EditMasks", "ArcshiftH3EditSegment", "ArcshiftH3EditComposite"].every(name => nodes.includes(name));
  const maskRtx = options("ArcshiftH3EditComposite", "rtx_quality").includes("HIGH");
  const faceProtection = options("ArcshiftH3EditComposite", "protect_faces").includes("ON");
  return { nodes, choices, loras, attention, h3Detail, maskRtx, faceProtection };
}

export function videoEditDefaults(catalog) {
  const settings = { ...VIDEO_EDIT_DEFAULTS };
  for (const [field, names] of Object.entries(catalog.choices)) settings[field] = names[0] || "";
  if (!catalog.nodes.includes("H3SLAAttention")) settings.sparseRatio = 0;
  return settings;
}

export function editAssignments(settings) {
  const swap = settings.mode === "swap";
  if (!swap) return [];
  const { assignments, signature } = settings;
  if (!assignments) {
    if (settings.picture) return [];
    if (!settings.characterProfileId || typeof settings.characterProfileId !== "string") throw new InputError("Choose a character or attach a portrait.");
    return [settings.characterProfileId];
  }
  if (!Array.isArray(assignments) || assignments.length > 64 || assignments.some(id => typeof id !== "string")
      || typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature)) throw new InputError("Run Find people again.");
  const ids = [...new Set(assignments.filter(Boolean))];
  if (ids.includes("@portrait") && !settings.picture) throw new InputError("Attach the portrait assigned to this person.");
  if (!ids.length || ids.length > 4) throw new InputError("Assign one to four characters to the tracked people.");
  return ids;
}

function checkNodes(prompt, catalog) {
  const missing = new Set(Object.values(prompt).map(node => node.class_type).filter(name => !catalog.nodes.includes(name)));
  if (missing.size) throw new InputError("Missing ComfyUI nodes: " + [...missing].join(", "));
}

function tracking(settings, catalog, source) {
  const { mode } = settings;
  choice(mode, ["swap", "change", "remove", "background", "scene"], "Edit mode");
  const target = ["swap", "scene"].includes(mode) ? "person" :
    text(settings.target, "Target", 120).trim() || (mode === "background" ? "person" : "");
  if (!target) throw new InputError("Name what you want to track.");
  const graph = structuredClone(template);
  const start = number(settings.start, "Start", 0, 86400);
  const end = start + number(settings.duration, "Duration", 1, 86400);
  const firstFrame = Math.round(start * 24);
  Object.assign(graph.source.inputs, {
    video: source.name,
    skip_first_frames: firstFrame,
    frame_load_cap: Math.round(end * 24) - firstFrame,
  });
  graph.sam.inputs.ckpt_name = file(settings.sam, catalog.choices.sam, "SAM 3.1");
  graph.target.inputs.text = target;
  const speed = choice(settings.trackingSpeed ?? "balanced", Object.keys(detectionIntervals), "Tracking speed");
  graph.track.inputs.detect_interval = detectionIntervals[speed];
  if (settings.initialMask && ["change", "remove", "background"].includes(mode)) {
    graph.paint = { class_type: "LoadImage", inputs: { image: settings.initialMask } };
    graph.initial = { class_type: "ImageToMask", inputs: { image: ["paint", 0], channel: "red" } };
    graph.track.inputs.initial_mask = ["initial", 0];
    graph.track.inputs.detect_interval = 1;
    delete graph.track.inputs.conditioning;
    delete graph.target;
  }
  // Upload names include a content hash. Only inputs that affect SAM belong here.
  const revision = text(settings.trackingRevision ?? "", "Tracking revision", 64);
  graph.track.inputs.cache_key = createHash("sha256").update(JSON.stringify([
    graph.source, graph.tracking_size, graph.sam, graph.target, graph.paint, graph.initial, graph.track, revision,
  ])).digest("hex");
  graph.plan.inputs.target = target;
  return graph;
}

export function buildTrackPreview(settings, catalog, source) {
  const { source: video, sam, target, tracking_size, track, paint, initial } = tracking(settings, catalog, source);
  const prompt = {
    source: video, sam, ...(paint ? { paint, initial } : { target }), tracking_size, track,
    tracks: { class_type: "ArcshiftEditTracks", inputs: { tracks: ["track", 0] } },
    track_preview: { class_type: "SAM3_TrackPreview", inputs: { track_data: ["tracks", 0], images: ["tracking_size", 0], opacity: 0.5, fps: 24 } },
  };
  checkNodes(prompt, catalog);
  return { prompt };
}

export function buildVideoEdit(settings, catalog, source, pictures) {
  const g = tracking(settings, catalog, source);
  const { mode, assignments, signature } = settings;
  const swap = mode === "swap";
  const scene = mode === "scene";
  const ids = editAssignments(settings);
  const description = text(settings.prompt, "Description", 2000).trim();
  if (swap && pictures.length !== (ids.length || 1)) throw new InputError("Choose a character or attach a portrait.");
  if (scene && !pictures.length) throw new InputError("Attach a picture of the person and setting.");
  if (!swap && mode !== "remove" && !description && !pictures.length) throw new InputError("Describe the result or attach a picture.");
  const component = key => file(settings[key], catalog.choices[key], key);
  g.model.inputs.unet_name = component("model");
  g.encoder.inputs.clip_name = component("textEncoder");
  g.vae.inputs.vae_name = component("vae");
  g.audio_vae.inputs.vae_name = component("audioVae");
  g.vision.inputs.clip_name = component("vision");
  g.describe_shots.inputs.model_name = g.vision.inputs.clip_name;
  let model = applyH3Sparse(g, ["model", 0], settings.sparseRatio);
  if (!g.h3_sparse && catalog.attention) model = ["attention", 0];
  else delete g.attention;
  const loras = videoLoras(settings.loras, catalog);
  g.shift.inputs.model = loras.some(lora => lora.on) ? applyH3Loras(g, model, loras) : model;

  const seed = boolean(settings.randomSeed, "Random seed") ? randomInt(2 ** 32) : number(settings.seed, "Seed", 0, 0xffffffff, true);
  const plan = g.plan.inputs, ref = g.reference.inputs;
  Object.assign(plan, {
    clip_seconds: choice(settings.segmentSeconds ?? 15, segmentSizes, "Segment length"),
    seed, steps: number(settings.steps, "Steps", 1, 100, true),
    resolution: choice(settings.resolution, ["480p", "576p", "736p", "768p", "1080p"], "Resolution"),
  });
  g.mask.inputs.expand = number(settings.margin, "Mask margin", 0, 120, true);
  if (settings.objectTracks !== undefined) {
    const ids = settings.objectTracks;
    if (!["change", "remove", "background"].includes(mode) || settings.initialMask ||
        typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature) ||
        !Array.isArray(ids) || !ids.length || ids.some(id => !Number.isSafeInteger(id) || id < 0) ||
        new Set(ids).size !== ids.length) throw new InputError("Preview tracking and select at least one object.");
    g.track.inputs.reuse_signature = signature;
    g.tracks.inputs.signature = signature;
    g.tracks.inputs.objects = JSON.stringify([...ids].sort((a, b) => a - b));
  }
  if (swap || scene) delete plan.target;
  if (swap && assignments) {
    g.tracks.inputs.signature = signature;
    g.tracks.inputs.selection = JSON.stringify(assignments.map(id => ids.indexOf(id) + 1));
    for (const node of [g.area, g.tight]) {
      node.class_type = "H3RoleMask";
      delete node.inputs.max_people;
      Object.assign(node.inputs, { labels: ["tracks", 1], subject: 0 });
    }
    g.shots.inputs.role_map = g.prompt.inputs.role_map = ["tight", 2];
    plan.roles = ids.map((_, i) => "the person marked " + (i + 1)).join("\n");
  }
  if (!swap && !scene) {
    g.plan.class_type = "H3ObjectSwapPlan";
    delete plan.roles;
    Object.assign(plan, { mode, change_to: description, keep_outline: mode === "change" });
    g.area.inputs.max_people = g.tight.inputs.max_people = 0;
    g.area.inputs.headroom = 0;
    if (mode === "background") {
      g.mask.inputs.flip_input = true;
      g.grey.inputs.mask = g.grey.inputs.size = ["mask", 0];
    }
    if (mode === "remove") {
      delete ref["ref_videos.ref_video_0"];
      delete ref["ref_video_audios.ref_video_audio_0"];
      delete g.grey;
      delete g.tight;
    }
  }
  if (scene) {
    // Broadcast one white mask across the entire clip, keeping its source soundtrack.
    g.mask = { class_type: "SolidMask", inputs: { value: 1, width: ["clip", 8], height: ["clip", 9] } };
    delete g.area;
    g.plan.class_type = "H3SceneSwapPlan";
    g.grey.inputs.neutral_background = true;
  }
  if (!pictures.length || mode === "remove") {
    delete plan.picture_1;
    delete plan.picture_1_text;
    delete ref["ref_images.ref_image_0"];
    delete g.picture;
    delete g.portrait;
    delete g.describe;
  } else {
    for (const [i, picture] of pictures.entries()) {
      const suffix = i ? "_" + (i + 1) : "";
      const load = "picture" + suffix, resize = "portrait" + suffix, describe = "describe" + suffix;
      g[load] = { class_type: "LoadImage", inputs: { image: picture.name } };
      g[resize] = { class_type: "ImageScaleToMaxDimension", inputs: { ...template.portrait.inputs, image: [load, 0] } };
      const prompt = swap || scene ? template.describe.inputs.prompt : "Describe the " + (mode === "background" ? "setting" : "main subject") + " in one sentence. No preamble.";
      g[describe] = { class_type: template.describe.class_type, inputs: { ...template.describe.inputs,
        model_name: g.vision.inputs.clip_name, prompt, image: [resize, 0] } };
      plan["picture_" + (i + 1)] = ref["ref_images.ref_image_" + i] = [load, 0];
      plan["picture_" + (i + 1) + "_text"] = [describe, 0];
    }
  }
  if ((swap || scene) && description) {
    g.direction = { class_type: "StringConcatenate", inputs: { string_a: ref.prompt, delimiter: "\n", string_b: description } };
    ref.prompt = ["direction", 0];
  }
  const preserve = mode === "change" && boolean(settings.keepOriginalDetail ?? true, "Keep original detail");
  if (preserve) {
    if (!catalog.h3Detail) throw new InputError("Restart ComfyUI through Arcshift to load Keep original detail, or turn it off.");
    // Keep the entire source aligned with H3's rounded canvas and the full-frame tracking masks.
    g.slice.inputs.crop = g.chain.inputs.crop = "disabled";
    g.edit_masks = { class_type: "ArcshiftH3EditMasks", inputs: {} };
    g.edit_segment = { class_type: "ArcshiftH3EditSegment", inputs: {
      masks: ["edit_masks", 0], segment: ["segment", 0], latent: ["context", 3],
      trim_frames: ["context", 1], start: ["offset", 1],
    } };
    g.end.inputs.segment = ["edit_segment", 0];
  }
  // Separate H3 checkpoint histories when the same seed is used with a different mask, prompt or model.
  const key = createHash("sha256").update(JSON.stringify(g)).digest("hex").slice(0, 16);
  g.chain.inputs.run_name = "arcshift_" + key;
  g.chain.inputs.generation_fingerprint = key;
  g.assembled = { class_type: "ArcshiftEditVideo", inputs: { path: ["assemble", 0] } };
  if (preserve) {
    g.composite = { class_type: "ArcshiftH3EditComposite", inputs: {
      video: ["assembled", 0], source: ["source", 0], masks: ["edit_masks", 0],
    } };
    if (boolean(settings.protectFaces ?? false, "Protect faces")) {
      if (!catalog.faceProtection) throw new InputError("Protect faces requires the local InsightFace buffalo_l models. Restart ComfyUI or turn off Protect faces.");
      g.composite.inputs.protect_faces = "ON";
    }
    if (boolean(settings.maskUpscale ?? false, "Upscale masked area")) {
      if (!catalog.nodes.includes("RTXVideoSuperResolution")) throw new InputError("Install the NVIDIA RTX nodes and restart ComfyUI, or turn off Upscale masked area.");
      if (!catalog.maskRtx) throw new InputError("Restart ComfyUI through Arcshift to load RTX support for Object Edit.");
      g.composite.inputs.rtx_quality = choice(settings.rtxQuality ?? VIDEO_EDIT_DEFAULTS.rtxQuality, ["LOW", "MEDIUM", "HIGH", "ULTRA"], "RTX VSR quality");
    }
  }
  g["47"] = { class_type: "ArcshiftVideoApproval", inputs: { video: [preserve ? "composite" : "assembled", 0] } };
  g["69"] = { class_type: "SaveVideo", inputs: saveVideoInputs(["47", 0], "VideoEdit", { reuseStreams: true }) };
  checkNodes(g, catalog);
  return { prompt: g, seed };
}

export function shorterVideoEdit(prompt, failure) {
  const reason = [failure.exception_type, failure.exception_message].join(" ");
  if (!/OutOfMemoryError|CUDA.*out of memory|GPU.*out of memory|out of (?:GPU |video )?memory.*(?:CUDA|GPU)|allocation on device|not enough (?:GPU memory|VRAM)/i.test(reason)
      || /DefaultCPUAllocator|CPU out of memory/i.test(reason)) return;
  const node = String(failure.node_id ?? "").split(".").at(-1);
  if (["source", "tracking_size", "track", "sam", "target", "motion_size", "assemble", "assembled", "edit_masks", "edit_segment", "composite", "47", "69"].includes(node)
      || /^describe(_\d+)?$/.test(node)) return;
  const limit = prompt.source.inputs.frame_load_cap;
  // The H3 planner rounds each segment down to 17k + 5 frames.
  const frames = seconds => Math.floor((Math.min(limit, seconds * 24) - 5) / 17) * 17 + 5;
  const size = segmentSizes.find(seconds => frames(seconds) < frames(prompt.plan.inputs.clip_seconds));
  if (!size) return;
  const retry = structuredClone(prompt);
  retry.plan.inputs.clip_seconds = size;
  const key = createHash("sha256").update(prompt.chain.inputs.generation_fingerprint + "/" + size).digest("hex").slice(0, 16);
  retry.chain.inputs.generation_fingerprint = key;
  retry.chain.inputs.run_name = "arcshift_" + key;
  return retry;
}
