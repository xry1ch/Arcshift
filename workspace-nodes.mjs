import { NODE_PACKAGE_SOURCES } from "./onboarding-node-install.mjs";
import { QWEN_EDIT_CLASSES } from "./qwen-image-edit.mjs";
import { QWEN_EDIT_MASK_CLASSES } from "./qwen-edit-mask.mjs";

const bundled = { id: "arcshift", name: "Arcshift nodes", source: "bundled" };
const core = { id: "comfyui", name: "ComfyUI built-in nodes", source: "core", url: "https://docs.comfy.org/installation/update_comfyui" };
const baseLoaders = ["UNETLoader", "CLIPLoader", "VAELoader"];
const approval = ["ArcshiftImageApproval"];
const imageSave = [...approval, "ArcshiftSaveImageMinimal"];
const enhance = ["YANC_LMStudio", ["> LMStudio"], false, "Enhance"];
const finish = [bundled, ["ArcshiftPhotoFinish"], false, "Photo Finish"];
const rgthree = ["rgthree-comfy", ["Power Lora Loader (rgthree)"]];
const refmod = ["ComfyUI-MiniMaxH3Mod", [
  "MiniMaxH3RefModsLoader", "MiniMaxH3RefModApply", "MiniMaxH3RefModInspect", "MiniMaxH3RefModExtract", "MiniMaxH3RefModSave",
], false, "RefMod"];
const krea = [
  [core, [...baseLoaders, "KSampler"]], [bundled, imageSave], ["comfyui-krea2-conditioning", ["ConditioningKrea2Rebalance"]],
  rgthree, finish,
];
const h3Image = [[core, [...baseLoaders, "MiniMaxH3ImageConditioning"]], [bundled, approval]];
const requirements = {
  generation: [...krea, enhance],
  i2i: [...krea, [bundled, ["ArcshiftCharacterPrompt"], false, "Describe image"]],
  character: [...krea, [bundled, ["ArcshiftVideoEnhance"], false, "Describe image"]],
  edit: [[core, [...baseLoaders, "Flux2Scheduler", "ReferenceLatent"]], [bundled, imageSave], rgthree, enhance, finish,
    [bundled, ["ArcshiftPreviewImage"], false, "Auto mask"]],
  qwen: [
    [core, QWEN_EDIT_CLASSES.filter((node) => !imageSave.includes(node))], [bundled, imageSave],
    [core, ["LoraLoader"], false, "LoRAs"], enhance, finish,
    [core, QWEN_EDIT_MASK_CLASSES, false, "Mask"],
    [core, ["CheckpointLoaderSimple", "CLIPTextEncode", "SAM3_Detect", "MaskToImage"], false, "SAM3"],
    [bundled, ["ArcshiftPreviewImage"], false, "Auto mask"],
  ],
  pruna: [...h3Image, refmod],
  "character-swap": h3Image,
  "video-edit": [
    [core, [...baseLoaders, "CheckpointLoaderSimple", "CLIPTextEncode", "TextGenerate", "LoraLoaderModelOnly",
      "MiniMaxH3ReferenceToVideo", "MiniMaxH3SigmaShift", "SAM3_VideoTrack", "SAM3_TrackPreview", "SaveVideo",
      "ImageScaleToMaxDimension", "ImageScaleToTotalPixels", "ComfyMathExpression", "ImageFromBatch", "RandomNoise", "KSamplerSelect", "SolidMask", "ImageToMask",
      "BasicGuider", "BasicScheduler", "SamplerCustomAdvanced", "VAEDecode", "VAEDecodeAudio", "StringConcatenate"]],
    [bundled, ["ArcshiftVideoApproval", "ArcshiftEditVideo", "ArcshiftEditTracks", "ArcshiftEditTracker", "ArcshiftEditMask",
      "ArcshiftEditDescribe", "ArcshiftH3EncoderHeadroom", "ArcshiftH3UnloadTextEncoder", "ArcshiftH3SamplingHeadroom", "ArcshiftH3UnloadModel"]],
    [bundled, ["ArcshiftH3EditMasks", "ArcshiftH3EditSegment", "ArcshiftH3EditComposite"], false, "Keep original detail"],
    [{ id: "rtx", name: "NVIDIA RTX nodes", source: "manual", url: "https://github.com/Comfy-Org/Nvidia_RTX_Nodes_ComfyUI" },
      ["RTXVideoSuperResolution"], false, "RTX VSR"],
    ["plaguekind-nodes", ["H3SLAAttention", "LTX_lora_loader", "H3AdaLNLoRAFix"], false, "Sparse attention and LoRAs"],
    [{ id: "vhs", name: "Video Helper Suite", source: "manual", url: "https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite" }, ["VHS_LoadVideo"]],
    [{ id: "oneclick", name: "H3 One-Click Swap", source: "manual", url: "https://github.com/D3voz/comfyui-h3-oneclick-swap" },
      ["H3OneClickSwapPlan", "H3ObjectSwapPlan", "H3SceneSwapPlan", "H3SoundtrackOrSilence", "H3SourceSlice", "H3PeopleMask",
        "H3RoleMask", "H3GreyMannequins", "H3ClipShots", "H3FillShots"]],
    [{ id: "context-loop", name: "MiniMax H3 Context Loop", source: "manual", url: "https://github.com/ethanfel/ComfyUI-MiniMaxH3-Context-Loop" },
      ["MiniMaxH3GenerationProfile", "MiniMaxH3ChainPlanModern", "MiniMaxH3SourceTimeline", "MiniMaxH3ChainLoopStart",
        "MiniMaxH3ChainCurrent", "MiniMaxH3ContexMaskedTarget", "MiniMaxH3ChainContext", "MiniMaxH3LoopTrim",
        "MiniMaxH3ChainSegmentSave", "MiniMaxH3ChainLoopEnd", "MiniMaxH3ChainAssemble"]],
    [{ id: "fantastic", name: "Fantastic MiniMax H3 Prompt Builder", source: "manual", url: "https://github.com/Adudeguyman/ComfyUI-Fantastic-MiniMaxH3-PromptBuilder" },
      ["MiniMaxH3FantasticVideoEditLatent"]],
  ],
  video: [
    [core, [...baseLoaders, "MiniMaxH3ImageToVideo", "CreateVideo", "SaveVideo"]],
    [core, ["MiniMaxH3ReferenceToVideo"], false, "References"],
    [bundled, ["ArcshiftVideoApproval"]],
    ["plaguekind-nodes", ["H3AdaLNLoRAFix", "H3SLAAttention", "H3MiniMaxCache", "LTX_lora_loader"]],
    ["comfyui-kjnodes", ["MiniMaxLowVRAMAttention", "MiniMaxChunkFeedForward"], false, "Low VRAM"],
    [bundled, ["ArcshiftVideoEnhance"], false, "Enhance"],
    refmod,
  ],
  post: [
    [core, ["CreateVideo", "SaveVideo"]], [bundled, [...imageSave, "ArcshiftVideoApproval"]],
    ["seedvr2_videoupscaler", ["SeedVR2LoadDiTModel", "SeedVR2LoadVAEModel", "SeedVR2VideoUpscaler"], false, "Upscale"],
    [{ id: "rtx", name: "NVIDIA RTX nodes", source: "manual", url: "https://github.com/Comfy-Org/Nvidia_RTX_Nodes_ComfyUI" },
      ["RTXVideoSuperResolution"], false, "RTX VSR"],
    [core, ["UpscaleModelLoader", "ImageUpscaleWithModel", "ImageScale"], false, "Model Upscaler"],
    [{ id: "rife", name: "ComfyUI Frame Interpolation", source: "manual", url: "https://github.com/Fannovel16/ComfyUI-Frame-Interpolation" },
      ["RIFE VFI"], false, "Frame Interpolation · rife49.pth"],
    [{ id: "mmaudio", name: "ComfyUI-MMAudio", source: "manual", url: "https://github.com/kijai/ComfyUI-MMAudio" },
      ["MMAudioModelLoader", "MMAudioFeatureUtilsLoader", "MMAudioSampler"], false, "Background audio"],
    [bundled, ["ArcshiftEnhanceVideoAudio"], false, "Voice enhancement"],
    [bundled, ["ArcshiftVideoEffects"], false, "Video effects"],
    [bundled, ["ArcshiftImageWatermark"], false, "Watermark"],
    [bundled, ["ArcshiftImageProcessing"], false, "Colors"],
    [bundled, ["ArcshiftLowQualityImage", "ArcshiftLowQualityVideo"], false, "Downgrade"],
    finish,
  ],
};

export const modelPackPanel = {
  krea2: "generation", klein: "edit", "h3-image": "pruna", "qwen-image-2.1": "qwen", "h3-video": "video",
  "h3-reference": "video", "video-edit": "video-edit", "character-swap": "character-swap", post: "post",
};

export function workspaceNodeClasses(panel, { requiredOnly = false, packageIds } = {}) {
  const relevant = requirements[panel].filter(([source, , required = true]) =>
    (!requiredOnly || required) && (!packageIds || packageIds.includes(source)));
  return [...new Set(relevant.flatMap(([, classes]) => classes))];
}

export function workspaceNodeStatus(panel, loaded, { installAvailable = false, simulated = false, staged = new Set(), checkFailures } = {}) {
  return requirements[panel].map(([dependency, classes, required = true, feature]) => {
    const external = typeof dependency === "string";
    const source = external ? "external" : dependency.source;
    const id = external ? dependency : dependency.id;
    const { name, version, url, sourceUrl } = external ? NODE_PACKAGE_SOURCES[id] : dependency;
    const unavailable = (simulated && (source === "bundled" || staged.has(id))) ? [] : classes.filter((node) => !loaded.has(node));
    const failedChecks = unavailable.filter((node) => checkFailures?.has(node));
    const missing = unavailable.filter((node) => !checkFailures?.has(node));
    const restartRequired = external && !simulated && staged.has(id) && missing.length > 0 && !failedChecks.length;
    return {
      id: feature && !external ? id + ":" + feature : id, name, version, url: sourceUrl || url, source, feature, required,
      missing, installed: !unavailable.length, installable: external && installAvailable && !restartRequired && !failedChecks.length,
      restartRequired, ...(failedChecks.length && { failedChecks }),
    };
  });
}
