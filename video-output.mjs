import { InputError, number, boolean, file, text } from "./workflow.mjs";

export const AUDIO_CLASSES = ["ArcshiftEnhanceVideoAudio", "MMAudioModelLoader", "MMAudioFeatureUtilsLoader", "MMAudioSampler"];

export function enhanceAudio(graph, catalog, source, settings, seed) {
  if (!catalog.nodes.includes("ArcshiftEnhanceVideoAudio")) throw new InputError("Restart ComfyUI with the updated Arcshift audio node.");
  const level = number(settings.level, "Background level", 0, 1);
  const follow_motion = boolean(settings.followMotion, "Follow motion");
  const description = text(settings.description, "Background sounds", 500).trim();
  const inputs = {
    ...source, level, follow_motion, seed,
    description: description || (follow_motion ? "" : "Quiet natural ambience, soft background room tone"),
  };
  graph.enhance_audio = { class_type: "ArcshiftEnhanceVideoAudio", inputs };
  if (level) {
    if (!catalog.nodes.includes("MMAudioSampler")) throw new InputError("Install ComfyUI-MMAudio or set the background level to zero.");
    const model = name => file(name + ".safetensors", catalog.mmaudio ?? [], "MMAudio " + name);
    graph.sound_model = { class_type: "MMAudioModelLoader", inputs: {
      mmaudio_model: model("mmaudio_large_44k_v2_fp16"), base_precision: "fp16",
    } };
    graph.features = { class_type: "MMAudioFeatureUtilsLoader", inputs: {
      vae_model: model("mmaudio_vae_44k_fp16"), synchformer_model: model("mmaudio_synchformer_fp16"),
      clip_model: model("apple_DFN5B-CLIP-ViT-H-14-384_fp16"), mode: "44k", precision: "fp16",
    } };
    inputs.model = ["sound_model", 0];
    inputs.features = ["features", 0];
  }
  return ["enhance_audio", 0];
}

export function saveVideoInputs(video, filenamePrefix, { reuseStreams = false } = {}) {
  const inputs = { video, filename_prefix: filenamePrefix, format: "mp4", "format.codec": "h264" };
  return reuseStreams ? { ...inputs, "format.codec.encoding": "auto" }
    : { ...inputs, "format.codec.encoding": "re-encode", "format.codec.encoding.crf": 10 };
}
