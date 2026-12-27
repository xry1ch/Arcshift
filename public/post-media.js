import { openImage, modelUpscaleSize, isImageFile, MAX_INPUT_BYTES, WATERMARK_POSITIONS } from "./image-input.js";
import { readDraftAsset, writeDraftAsset } from "./draft-media.js";
import { createColorEditor } from "./color-editor.js";
import { gradeName } from "./color-suite.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
function encodeImage(bitmap, type = "image/png") {
  const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height });
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob?.type === type) resolve(blob);
    else reject(new Error("Could not encode the image in the requested format."));
  }, type, 0.96));
}
const VIDEO_EFFECTS = { deflicker: "Deflicker", interpolation: "Frame Interpolation", motionBlur: "Motion Blur", colorSuite: "Color Suite", filmGrain: "Film Grain" };
const EFFECTS = { enhanceAudio: "Enhance audio", upscale: "Upscale", colors: "Image Processing", finish: "Photo Finish", ...VIDEO_EFFECTS, downgrade: "Low quality", watermark: "Watermark", transitions: "Start & end", optimize: "Optimize" };
const compatible = (effect, media) => media === "image" ? !["enhanceAudio", "transitions", "optimize"].includes(effect) && !(effect in VIDEO_EFFECTS) : !["colors", "finish"].includes(effect);
const activeEffects = (value) => Object.keys(EFFECTS).filter((effect) => value?.effects?.[effect] && compatible(effect, value.mediaType));
export function resetPostSettings(current, defaults) {
  const { mediaType } = current;
  const reset = { ...structuredClone(defaults), mediaType };
  const keep = mediaType === "image"
    ? ["videoUpscaler", "rtxQuality", "videoBatch", "temporalOverlap", "audioLevel", "audioMode", "audioDescription",
      "deflickerStrength", "targetFps", "shutterAngle", "grainAmount", "grade", "optimizePreset",
      "startMode", "startSeconds", "startBlack", "startBlur", "endMode", "endSeconds", "endBlack", "endBlur"]
    : ["colors", "finish", "imageUpscaler", "upscaleModel"];
  for (const key of keep) reset[key] = current[key];
  for (const effect of Object.keys(reset.effects)) {
    if (!compatible(effect, mediaType)) reset.effects[effect] = current.effects[effect];
  }
  return reset;
}

const optimizeOnly = post => post.mediaType === "video" && post.effects.optimize && activeEffects(post).length === 1;
export const postUpscaler = (post) => (post.mediaType === "video" ? post.videoUpscaler : post.imageUpscaler) ?? "seedvr2";
export const usesPostSeed = (post) => post.effects.downgrade || (post.mediaType === "video" && (post.effects.filmGrain || post.effects.enhanceAudio)) || (post.effects.upscale && postUpscaler(post) === "seedvr2");
const ENGINE_LABELS = { seedvr2: "SeedVR2", rtx: "NVIDIA RTX VSR", model: "Model Upscaler" };
const OPTIMIZE_HINTS = {
  Quality: "Light compression to retain fine detail. Already compressed clips may grow.",
  Balanced: "A smaller file for everyday sharing. Some fine detail may soften.",
  Compact: "Strongest compression. Check textures and fast motion for artifacts.",
};
const videoSize = bytes => bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function optimizeNote({ source_bytes: source, optimized_bytes: output } = {}) {
  if (!(source > 0 && output > 0)) return "";
  const percent = Math.round(Math.abs(output - source) * 100 / source);
  const change = percent ? `${percent}% ${output < source ? "smaller" : "larger"}` : "Similar size";
  return `Source ${videoSize(source)} → Preview ${videoSize(output)} · ${change}`;
}

function upscaleSize(width, height, value) {
  if (postUpscaler(value) === "model") return modelUpscaleSize(width, height, value.scale);
  if (postUpscaler(value) === "rtx") {
    // Match the RTX node's integer truncation and Python's round-to-even on the 8 px grid.
    return [width, height].map((edge) => {
      const units = Math.floor(edge * value.scale) / 8;
      return Math.max(8, 8 * (units % 2 === 0.5 ? Math.floor(units) : Math.round(units)));
    });
  }
  const short = Math.min(width, height), factor = Math.min(value.scale, 16384 / Math.max(width, height));
  const resolution = Math.max(16, 2 * Math.round(short * factor / 2));
  let w = Math.floor(width * resolution / short), h = Math.floor(height * resolution / short);
  if (Math.max(w, h) > 16384) { const cap = 16384 / Math.max(w, h); w = Math.round(w * cap); h = Math.round(h * cap); }
  return [w, h];
}

export async function isVideoContainer(file) {
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const text = (start, end) => String.fromCharCode(...header.subarray(start, end));
  return header.length === 12 && (
    text(4, 8) === "ftyp" ||
    text(0, 4) === "\x1a\x45\xdf\xa3" ||
    (text(0, 4) === "RIFF" && text(8, 12) === "AVI ")
  );
}

function replacementType(kind, name) {
  if (kind === "video") return /\.mp4$/i.test(name) ? "video/mp4" : null;
  if (/\.jpe?g$/i.test(name)) return "image/jpeg";
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.webp$/i.test(name)) return "image/webp";
  return null;
}

async function digest(blob) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())).join(",");
}

async function checkVideo(blob) {
  if (await blob.slice(4, 8).text() !== "ftyp") throw new Error("The result is not an MP4.");
  const video = document.createElement("video");
  video.muted = true;
  video.src = URL.createObjectURL(blob);
  try {
    await new Promise((resolve, reject) => {
      const fail = () => reject(new Error("Cannot verify playback of the processed MP4."));
      const timer = setTimeout(fail, 15000);
      video.onloadeddata = () => { clearTimeout(timer); resolve(); };
      video.onerror = () => { clearTimeout(timer); fail(); };
    });
  } finally { URL.revokeObjectURL(video.src); }
}

async function replaceFile({ kind, type, handle, file, hash }, output, onlyIfSmaller) {
  if (output?.type !== "output" || output.media_type !== kind) throw new Error("Missing processed file.");
  const response = await fetch(output.url, { cache: "no-store" });
  if (response.status !== 200) throw new Error("Could not read the processed file.");
  let blob = await response.blob();
  if (kind === "video") {
    if (!/\.mp4$/i.test(output.filename)) throw new Error("Missing processed MP4.");
    if (onlyIfSmaller && blob.size >= file.size) return null;
    await checkVideo(blob);
  }
  else {
    if (await blob.slice(1, 4).text() !== "PNG") throw new Error("Invalid image output.");
    const bitmap = await createImageBitmap(blob);
    try {
      if (type !== "image/png") blob = await encodeImage(bitmap, type);
    } finally { bitmap.close(); }
  }
  const current = await handle.getFile();
  if (current.lastModified !== file.lastModified || current.size !== file.size || await digest(current) !== hash) {
    throw new Error("The original was modified while processing.");
  }
  const writer = await handle.createWritable({ mode: "exclusive" });
  try {
    await writer.write(blob);
    await writer.close();
  } catch (failure) {
    await writer.abort().catch(() => {});
    throw failure;
  }
  return blob;
}

export function createPostMedia({ getSettings, isActive, onChange, onBusyChange, fillSelect, setControl }) {
  const sources = { image: null, video: null, watermark: null }, versions = { image: 0, video: 0, watermark: 0 };
  const effectRows = $$("[data-post-effect]");
  const imageEffects = $("#post-image-effects");
  let busy = false, loaded = false, loadPromise, bootstrap;
  const config = () => getSettings()?.post;
  let beforeReset;
  function clearUndo() {
    beforeReset = undefined;
    $("#post-undo").hidden = true;
  }
  const refreshGrade = createColorEditor(config, () => { clearUndo(); onChange(); });
  const presets = $$("#post-model-presets input");
  const modelSelect = $("#post-upscale-model");
  let blocked = false;

  const positionName = position => position[0].toUpperCase() + position.slice(1).replace("-", " ");
  WATERMARK_POSITIONS.forEach((position, index) => {
    const label = document.createElement("label");
    const input = document.createElement("input"), icon = document.createElement("span");
    Object.assign(input, { type: "radio", name: "watermark-position", value: position });
    input.dataset.setting = "post.watermarkPosition";
    label.title = positionName(position);
    input.setAttribute("aria-label", label.title);
    icon.textContent = "↖↑↗←•→↙↓↘"[index];
    label.append(input, icon);
    $("#post-watermark-position").append(label);
  });
  const frame = $("#post-source-frame"), preview = $("#post-watermark-preview");
  function drawWatermark() {
    const value = config(), logo = sources.watermark?.bitmap;
    const media = value?.mediaType === "video" ? $("#post-source-video") : sources.image?.bitmap;
    const width = media?.videoWidth ?? media?.width, height = media?.videoHeight ?? media?.height;
    preview.hidden = !(logo && width && height && value?.effects.watermark && sources[value.mediaType]);
    if (preview.hidden) return;
    const scale = Math.min(frame.clientWidth / width, frame.clientHeight / height);
    const ratio = Math.min(width * value.watermarkSize / 100 / logo.width, height / logo.height);
    const w = Math.max(1, Math.round(logo.width * ratio)), h = Math.max(1, Math.round(logo.height * ratio));
    const pad = Math.round(Math.min(width, height) * 0.02);
    const index = WATERMARK_POSITIONS.indexOf(value.watermarkPosition);
    function offset(space, anchor) {
      const center = Math.floor(space / 2);
      const gap = Math.min(pad, center);
      const start = [gap, center, space - gap][anchor];
      return Math.round(start + (center - start) * value.watermarkOffset / 100);
    }
    preview.style.width = w * scale + "px";
    preview.style.height = h * scale + "px";
    preview.style.left = (frame.clientWidth - width * scale) / 2 + offset(width - w, index % 3) * scale + "px";
    preview.style.top = (frame.clientHeight - height * scale) / 2 + offset(height - h, Math.floor(index / 3)) * scale + "px";
  }
  new ResizeObserver(drawWatermark).observe(frame);

  function renderUpscaleModels() {
    const models = bootstrap.catalog?.upscaleModels || [];
    const key = (name = "") => name.toLowerCase().replaceAll("\\", "/");
    const modelId = (name) => key(name).split("/").pop().replace(/\.[^.]+$/, "").replace(/[-_ ]/g, "");
    for (const preset of presets) {
      preset.value = models.find((name) => modelId(name) === modelId(preset.dataset.model)) || "";
      preset.parentElement.title = preset.value || `${preset.dataset.model} is not installed`;
    }
    const value = config();
    value.upscaleModel = models.find((name) => key(name) === key(value.upscaleModel))
      || value.upscaleModel || presets.find((preset) => preset.value)?.value || models[0] || "";
    modelSelect.replaceChildren(...models.map((name) => new Option(name, name)));
    if (!models.includes(value.upscaleModel)) {
      const label = value.upscaleModel ? `${value.upscaleModel} · unavailable` : "No models installed";
      const unavailable = new Option(label, value.upscaleModel);
      unavailable.disabled = true;
      modelSelect.prepend(unavailable);
    }
    $("#post-model-presets").hidden = !presets.some((preset) => preset.value);
  }
  const overwrite = $("#post-replace-original");
  let destination;
  function resetOverwrite() {
    overwrite.checked = false;
    destination = null;
  }
  overwrite.onchange = async () => {
    const kind = config().mediaType, source = sources[kind];
    $("#post-replace-result").hidden = true;
    error();
    if (!overwrite.checked || !source) { resetOverwrite(); refresh(); return; }
    const type = replacementType(kind, source.name);
    refresh();
    try {
      const handle = source.handle || (await window.showOpenFilePicker({
        types: [{ description: "Original " + kind, accept: { [type]: type === "image/jpeg" ? [".jpg", ".jpeg"] : ["." + type.split("/")[1]] } }],
      }))[0];
      if (handle.name !== source.name) throw new Error("Select the original file you attached.");
      if (await handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error("Write access is required to replace the original.");
      const file = await handle.getFile();
      const hash = await digest(source.blob);
      if (file.size !== source.blob.size || await digest(file) !== hash) throw new Error("The selected file differs from the attached source.");
      if (source !== sources[kind] || kind !== config()?.mediaType || !overwrite.checked) return;
      destination = { kind, type, handle, file, hash };
    } catch (failure) {
      if (source !== sources[kind] || kind !== config()?.mediaType) return;
      resetOverwrite();
      if (failure.name !== "AbortError") error(failure.message);
    } finally { refresh(); }
  };
  function error(message = "") { $("#post-media-error").textContent = message; $("#post-media-error").hidden = !message; }
  function replace(kind, source) {
    if (kind === config()?.mediaType) {
      resetOverwrite();
      $("#post-replace-result").hidden = true;
    }
    sources[kind]?.bitmap?.close(); if (sources[kind]?.url) URL.revokeObjectURL(sources[kind].url);
    sources[kind] = source ? { ...source, url: URL.createObjectURL(source.blob) } : null;
    refresh();
  }
  function sliders(id, fields, prefix) {
    if ($(id).children.length) return;
    for (const field of fields) {
      const row = document.createElement("div"); row.className = "slider-field";
      if (field.key === "motion_smearing") row.dataset.postVideo = "";
      const label = document.createElement("label"); label.htmlFor = `post-${field.key}`; label.textContent = field.label;
      const range = document.createElement("input"); range.type = "range"; range.id = label.htmlFor;
      Object.assign(range, { min: field.min, max: field.max, step: field.step }); range.dataset.setting = `${prefix}.${field.key}`;
      const number = range.cloneNode(); number.type = "number"; number.removeAttribute("id"); number.setAttribute("aria-label", `${field.label} value`);
      row.append(label, range, number); $(id).append(row);
    }
  }
  function syncValues() {
    for (const element of $$('[data-setting^="post."]')) {
      const value = element.dataset.setting.split(".").slice(1).reduce((object, key) => object?.[key], config());
      if (element === document.activeElement && element.type === "number" && Number(element.value) === value) continue;
      setControl(element, value);
    }
  }
  for (const edge of ["start", "end"]) {
    sliders("#post-" + edge, [
      { key: edge + "Seconds", label: "Duration (s)", min: 0.1, max: 30, step: 0.1 },
      { key: edge + "Black", label: edge === "start" ? "Fade from black (%)" : "Fade to black (%)", min: 1, max: 100, step: 1 },
      { key: edge + "Blur", label: "Blur intensity (%)", min: 1, max: 100, step: 1 },
    ], "post");
  }
  function transitionCaption(value) {
    const captions = [];
    for (const edge of ["start", "end"]) {
      const mode = value[edge + "Mode"];
      const sliders = $("#post-" + edge);
      sliders.hidden = mode === "off";
      if (sliders.hidden) continue;
      $("#post-" + edge + "Black").closest(".slider-field").hidden = mode === "blur";
      $("#post-" + edge + "Blur").closest(".slider-field").hidden = mode === "black";
      captions.push(`${edge === "start" ? "Start" : "End"} ${value[edge + "Seconds"]} s`);
    }
    return captions.join(" · ");
  }
  function refresh() {
    const value = config();
    if (!value) return;
    $("#post-scale-value").value = `×${value.scale}`;
    $("#post-scale").setAttribute("aria-valuetext", `×${value.scale}`);
    $("#post-scale").style.setProperty("--range-fill", `${(value.scale - 1) / 3 * 100}%`);
    const video = value.mediaType === "video", source = sources[value.mediaType];
    $("#post-replace-options").hidden = !source;
    const supported = window.isSecureContext && (window.showOpenFilePicker || source?.handle?.createWritable);
    const type = replacementType(value.mediaType, source?.name);
    const checking = overwrite.checked && !destination;
    overwrite.disabled = !supported || !type || busy || checking;
    $("#post-replace-hint").textContent = !type ? (video ? "Only MP4 files can be replaced." : "Replacement supports PNG, JPEG and WebP.")
      : !supported ? "This browser can only save a copy."
      : checking ? "Confirm access to the original file…"
      : overwrite.checked && optimizeOnly(value) ? "Review required. Replaces only if smaller. Keep this tab open."
      : overwrite.checked ? "Manual approval required to overwrite the original. Keep this tab open."
      : "The original stays unchanged.";
    $("#post-source-frame").hidden = !source;
    $("#post-source-image").hidden = !source || video;
    $("#post-source-video").hidden = !source || !video;
    $("#post-remove").hidden = !source;
    $("#post-pick-label").textContent = source ? "Change file" : video ? "Choose a video" : "Choose an image";
    $("#post-pick-hint").textContent = source ? "" : video ? "Drop here · Up to 256 MB" : "Drop or paste · Up to 16 MP";
    $("#post-pick-hint").hidden = !!source;
    $("#post-pick").disabled = busy; $("#post-remove").disabled = busy;
    $("#post-watermark-pick").disabled = $("#post-watermark-remove").disabled = busy;
    $("#post-watermark-pick span").textContent = sources.watermark ? "Change image" : "Choose image";
    $("#post-watermark-remove").hidden = $("#post-watermark-pick img").hidden = !sources.watermark;
    for (const [kind, id] of [["image", "#post-source-image"], ["video", "#post-source-video"], ["watermark", "#post-watermark-pick img"], ["watermark", "#post-watermark-preview"]]) {
      const url = sources[kind]?.url;
      if (url && $(id).getAttribute("src") !== url) $(id).src = url;
      if (!url) { if (kind === "video") $(id).pause(); $(id).removeAttribute("src"); }
    }
    if (!video) $("#post-source-video").pause();
    refreshGrade();
    drawWatermark();
    const width = video ? $("#post-source-video").videoWidth : source?.bitmap?.width, height = video ? $("#post-source-video").videoHeight : source?.bitmap?.height;
    if (source && width && height) {
      const [w, h] = upscaleSize(width, height, value);
      const prefix = postUpscaler(value) === "model" ? "" : "≈ ";
      $("#post-output-size").textContent = `${width} × ${height} → ${prefix}${w} × ${h} px`;
    } else $("#post-output-size").textContent = source ? "Output size is calculated from the source when processing." : "Attach a source to see the output size.";
    $("#post-source-info").hidden = !source;
    $("#post-source-name").textContent = $("#post-source-name").title = source?.name ?? "";
    $("#post-source-details").textContent = !source ? "" : source.bitmap ? `${width} × ${height}` : videoSize(source.blob.size);
    const active = activeEffects(value);
    const missingRife = video && bootstrap?.catalog && !bootstrap.catalog.rife;
    const transitions = video && transitionCaption(value);
    const missingTransitions = active.includes("transitions") && bootstrap?.catalog && !bootstrap.catalog.transitions;
    const missingGrade = active.includes("colorSuite") && bootstrap?.catalog && !bootstrap.catalog.colorSuite;
    const missingOptimize = active.includes("optimize") && bootstrap?.catalog && !bootstrap.catalog.optimize;
    $("#post-optimize-hint").textContent = OPTIMIZE_HINTS[value.optimizePreset] ?? "Restart Arcshift and reload this page to enable Optimize.";
    $("#post-transitions-hint").textContent = !transitions ? "Choose a start or end transition."
      : "Effects ease out from the first frame and build up to the last. Overlapping durations shrink to fit the clip.";
    $("#post-audio-hint").textContent = value.audioLevel
      ? "ClearVoice isolates speech. MMAudio replaces the background. Set the level to 0 for speech only."
      : "ClearVoice keeps speech and removes the background.";
    const captions = {
      enhanceAudio: value.audioLevel ? `Background · ${value.audioLevel}%` : "Speech only",
      deflicker: `Exposure smoothing · ${value.deflickerStrength}%`,
      interpolation: missingRife ? "RIFE · Setup needed" : `RIFE · ${value.targetFps} fps`,
      motionBlur: `Shutter angle · ${value.shutterAngle}°`,
      colorSuite: value.grade && `${gradeName(value.grade)} · ${value.grade.mix}%`,
      filmGrain: `Monochrome · ${value.grainAmount}%`,
      transitions: transitions || "Choose a start or end transition",
      optimize: value.optimizePreset ? `${value.optimizePreset} · H.264 MP4` : "Restart Arcshift to enable",
      watermark: sources.watermark ? `${positionName(value.watermarkPosition)} · ${value.watermarkSize}%` : "Choose a logo or image",
    };
    imageEffects.inert = video;
    imageEffects.toggleAttribute("data-filtered", video);
    for (const row of effectRows) {
      row.toggleAttribute("data-active", active.includes(row.dataset.postEffect));
      const caption = captions[row.dataset.postEffect];
      if (caption) row.querySelector("small").textContent = caption;
    }
    for (const element of $$("[data-post-video]")) element.hidden = !video;
    const engine = postUpscaler(value), rtx = engine === "rtx", model = engine === "model";
    const missingRtx = rtx && bootstrap?.catalog && !bootstrap.catalog.nodes.includes("RTXVideoSuperResolution");
    const models = bootstrap?.catalog?.upscaleModels || [];
    const missingModel = model && !models.includes(value.upscaleModel);
    $("#post-image-engine").hidden = video;
    $("#post-model-options").hidden = !model;
    if (model) {
      const preset = presets.find((item) => item.value === value.upscaleModel);
      modelSelect.title = value.upscaleModel;
      $("#post-model-hint").textContent = !models.length ? "Add a model to ComfyUI/models/upscale_models and refresh the model list."
        : missingModel ? "This model is unavailable. Choose another model or refresh the list."
        : preset?.dataset.hint || "The model runs at its native scale, then resizes to the selected output.";
    }
    const detail = missingRtx || missingModel ? "Setup needed" : `×${value.scale}`;
    $("#post-upscale-caption").textContent = `${ENGINE_LABELS[engine]} · ${detail}`;
    $("#post-upscaler-hint").textContent = missingRtx ? "Install ComfyUI_NVIDIA_RTX_Nodes in ComfyUI Manager and restart ComfyUI, or choose SeedVR2."
      : rtx ? "Fast video enhancement on an NVIDIA RTX GPU." : "Restore fine detail with a generative model.";
    $("#post-seedvr-options").hidden = engine !== "seedvr2";
    $("#post-rtx-options").hidden = !rtx || missingRtx;
    $("#post-seed-row").hidden = !usesPostSeed(value);
    const status = active.length ? `${active.length} ${active.length === 1 ? "effect" : "effects"} enabled · One job` : `Enable an effect to process this ${value.mediaType}.`;
    if ($("#post-stack-status").textContent !== status) $("#post-stack-status").textContent = status;
    const effectNodes = {
      enhanceAudio: ["ArcshiftEnhanceVideoAudio"],
      optimize: [],
      upscale: rtx ? ["RTXVideoSuperResolution"] : model ? ["UpscaleModelLoader", "ImageUpscaleWithModel", "ImageScale"]
        : ["SeedVR2VideoUpscaler", "SeedVR2LoadDiTModel", "SeedVR2LoadVAEModel", "GetImageSize", "ComfyMathExpression"],
      downgrade: [video ? "ArcshiftLowQualityVideo" : "ArcshiftLowQualityImage"],
      colors: ["ArcshiftImageProcessing"],
      finish: ["ArcshiftPhotoFinish"],
      watermark: ["JoinImageWithAlpha", "ArcshiftImageWatermark", ...(video ? ["ArcshiftVideoEffects"] : [])],
    };
    const required = active.flatMap((effect) => effectNodes[effect] ?? ["ArcshiftVideoEffects"]);
    if (active.length) {
      if (video) {
        required.push("ArcshiftVideoApproval", "SaveVideo");
        if (active.includes("upscale")) required.push("GetVideoComponents", "CreateVideo");
      } else required.push("JoinImageWithAlpha", "ArcshiftImageApproval", "ArcshiftSaveImageMinimal");
    }
    const missingNodes = bootstrap?.catalog ? [...new Set(required)].filter((name) => !bootstrap.catalog.nodes.includes(name) && name !== "RTXVideoSuperResolution") : [];
    const needRife = missingRife && active.includes("interpolation");
    blocked = (active.includes("watermark") && !sources.watermark) || !!needRife || missingNodes.length > 0 || ((missingModel || missingRtx) && active.includes("upscale"))
      || (active.includes("transitions") && !transitions) || !!missingTransitions || !!missingGrade || !!missingOptimize;
    $("#post-node-notice").hidden = !missingNodes.length && !needRife && !missingTransitions && !missingGrade && !missingOptimize;
    $("#post-node-notice").textContent = needRife ? "Install ComfyUI Frame Interpolation with RIFE VFI and rife49.pth, then restart ComfyUI."
      : missingTransitions ? "Restart ComfyUI through Arcshift to load Start & end."
      : missingGrade ? "Restart ComfyUI through Arcshift to load Color Suite."
      : missingOptimize ? "Restart ComfyUI through Arcshift to load Optimize."
      : missingNodes.length ? `Restart ComfyUI to load: ${missingNodes.join(", ")}.` : "";
    onBusyChange();
  }
  async function attach(file, transfer = false, handle = null, kind = isImageFile(file) ? "image" : "video") {
    if (!file || !config() || busy) return;
    const version = ++versions[kind];
    busy = true; error(); refresh();
    try {
      if (kind === "video" && (!file.size || file.size > 256 * 1024 * 1024)) throw new Error("Choose a video smaller than 256 MB.");
      if (kind === "video" && transfer && !await isVideoContainer(file)) throw new Error("Use an MP4, MOV, WebM, MKV or AVI video.");
      const image = kind === "video" ? { blob: file } : await openImage(file);
      image.handle = await handle;
      if (image.bitmap && (Math.min(image.bitmap.width, image.bitmap.height) < 16 || image.bitmap.width * image.bitmap.height > 16_000_000)) { image.bitmap.close(); throw new Error("Choose an image between 16 pixels per side and 16 MP."); }
      if (versions[kind] !== version) { image.bitmap?.close(); return; }
      if (kind !== "watermark") { clearUndo(); config().mediaType = kind; }
      replace(kind, { ...image, name: file.name || (kind === "video" ? "Video" : "Image") });
      syncValues(); onChange();
      try { await writeDraftAsset(`post-${kind}`, { blob: image.blob, name: file.name }); } catch { error("Arcshift storage is unavailable. This source is available for this session."); }
      return versions[kind] === version;
    } catch (failure) {
      error(failure.message);
      if (transfer) throw failure;
    }
    finally { busy = false; refresh(); }
  }
  async function load() {
    if (loaded) return;
    loadPromise ||= (async () => {
      for (const kind of Object.keys(sources)) {
        const version = versions[kind];
        try {
          const item = await readDraftAsset(`post-${kind}`);
          if (item) { const image = kind === "video" ? item : await openImage(item.blob); if (version === versions[kind]) replace(kind, { ...image, name: item.name }); else image.bitmap?.close(); }
        } catch { error("Could not restore a source file. Attach it again."); }
      }
      loaded = true; refresh();
    })();
    await loadPromise;
  }
  $("#post-pick").addEventListener("click", () => $("#post-file").click());
  $("#post-source-video").addEventListener("loadedmetadata", refresh);
  $("#post-source-video").addEventListener("emptied", refresh);
  $("#post-file").addEventListener("change", (event) => { if (event.target.files[0]) attach(event.target.files[0]); event.target.value = ""; });
  async function removeSource(kind) {
    versions[kind]++; error(); replace(kind, null);
    try { await writeDraftAsset(`post-${kind}`, null); } catch { error("Could not remove the stored source. Arcshift storage is unavailable."); }
  }
  $("#post-remove").onclick = () => removeSource(config().mediaType);
  $("#post-watermark-remove").onclick = () => removeSource("watermark");
  $("#post-watermark-pick").onclick = () => $("#post-watermark-file").click();
  $("#post-watermark-file").onchange = ({ target }) => {
    if (target.files[0]) attach(target.files[0], false, null, "watermark");
    target.value = "";
  };
  $("#post-watermark-pick").ondragover = (event) => event.preventDefault();
  $("#post-watermark-pick").addEventListener("drop", (event) => {
    event.preventDefault();
    attach(event.dataTransfer.files[0], false, null, "watermark");
  });
  $("#post-source-drop").addEventListener("dragover", (event) => { event.preventDefault(); event.currentTarget.classList.add("drag-over"); });
  $("#post-source-drop").addEventListener("dragleave", (event) => event.currentTarget.classList.remove("drag-over"));
  $("#post-source-drop").addEventListener("drop", (event) => {
    event.preventDefault(); event.currentTarget.classList.remove("drag-over");
    const file = event.dataTransfer.files[0];
    if (file) attach(file, false, event.dataTransfer.items[0]?.getAsFileSystemHandle?.().catch(() => null));
  });
  document.addEventListener("paste", (event) => {
    if (!isActive() || document.querySelector("dialog[open]")) return;
    const file = [...event.clipboardData.files].find(isImageFile); if (file) { event.preventDefault(); attach(file); }
  });
  function applyPostSettings(value) {
    resetOverwrite();
    getSettings().post = value;
    renderUpscaleModels();
    syncValues(); refresh(); onChange();
  }
  $("#post-reset").addEventListener("click", () => {
    beforeReset = config();
    for (const row of effectRows) {
      if (compatible(row.dataset.postEffect, beforeReset.mediaType)) row.querySelector("details").open = false;
    }
    applyPostSettings(resetPostSettings(beforeReset, bootstrap.defaults.post));
    $("#post-undo").hidden = false;
  });
  $("#post-undo").addEventListener("click", () => {
    applyPostSettings(beforeReset);
    clearUndo();
    $("#post-reset").focus();
  });
  return {
    refresh,
    requirement() {
      if (busy) return "Preparing input…";
      const value = config();
      if (!value || !sources[value.mediaType]) return value?.mediaType === "video" ? "Choose a video" : "Choose an image";
      if (!activeEffects(value).length) return "Enable an effect";
      if (value.effects.watermark && !sources.watermark) return "Choose a watermark";
      if (overwrite.checked && !destination) return "Allow file access";
      return blocked ? "Check effect settings" : "";
    },
    pauseSource: () => $("#post-source-video").pause(),
    replacement() {
      $("#post-replace-result").hidden = true;
      if (!overwrite.checked) return;
      const kind = config().mediaType, source = sources[kind], target = destination;
      const onlyIfSmaller = optimizeOnly(config());
      if (target?.kind !== kind) throw new Error("Allow access to the original file first.");
      resetOverwrite();
      refresh();
      return async (output) => {
        const blob = await replaceFile(target, output, onlyIfSmaller);
        if (sources[kind] !== source) return;
        if (!blob) {
          if (config()?.mediaType === kind) {
            $("#post-replace-result").textContent = "Copy saved. Original kept because the copy was not smaller.";
            $("#post-replace-result").hidden = false;
          }
          return;
        }
        const name = target.file.name;
        const bitmap = kind === "image" ? await createImageBitmap(blob).catch(() => null) : null;
        if (sources[kind] !== source) { bitmap?.close(); return; }
        const fits = kind === "image" ? bitmap && bitmap.width * bitmap.height <= 16_000_000 && blob.size <= MAX_INPUT_BYTES : blob.size <= 256 * 1024 * 1024;
        if (!fits) bitmap?.close();
        replace(kind, fits ? { blob, bitmap, name, handle: target.handle } : null);
        if (config()?.mediaType === kind) {
          $("#post-replace-result").textContent = "Original replaced.";
          $("#post-replace-result").hidden = false;
          if (!fits) error("Original replaced. The new file cannot be loaded as an input.");
        }
        try { await writeDraftAsset("post-" + kind, fits ? { blob, name } : null); }
        catch { error("Original replaced. Could not update the stored draft."); }
      };
    },
    label: ({ post }) => `${post.mediaType === "video" ? "Video" : "Image"} · ${activeEffects(post).map((effect) => effect === "upscale" ? ENGINE_LABELS[postUpscaler(post)] : EFFECTS[effect]).join(" + ")}`,
    disabled: (element) => (config().mediaType === "video" && !!element.closest("[data-post-image-effect]"))
      || (config().mediaType !== "video" && !!element.closest("[data-post-video]"))
      || (!config().optimizePreset && !!element.closest('[data-post-effect="optimize"]'))
      || !!element.closest('[data-post-effect-options="transitions"] [hidden]')
      || !!element.closest("#post-seedvr-options, #post-rtx-options, #post-image-engine, #post-model-options")?.hidden
      || (!config().audioLevel && ["post.audioMode", "post.audioDescription"].includes(element.dataset.setting))
      || (element.name === "post-model-preset" && !element.value)
      || (element === modelSelect && !bootstrap?.catalog?.upscaleModels?.length)
      || (element.dataset.setting === "post.seed" && config().randomSeed) || !!element.closest("#post-seed-row")?.hidden
      || (element.dataset.setting === "post.finish.seed" && config().finish.randomSeed),
    reportValidity() {
      const active = activeEffects(config());
      return $$('[data-setting^="post."]').every((element) => {
        const effect = element.closest("[data-post-effect-options]")?.dataset.postEffectOptions;
        return (effect && !active.includes(effect)) || element.reportValidity();
      });
    },
    changed(path) {
      clearUndo();
      if (path === "post.mediaType") { resetOverwrite(); $("#post-replace-result").hidden = true; error(); }
      if (path === "post.look") [config().blur, config().blockiness, config().noise, config().motion_smearing] = bootstrap.postFields.looks[config().look];
      const effect = effectRows.find((row) => path === `post.effects.${row.dataset.postEffect}`);
      if (path === "post.effects.colorSuite" && config().effects.colorSuite &&
          (!config().grade.mix || gradeName(config().grade) === "Original")) {
        config().grade = { ...bootstrap.defaults.post.grade };
      }
      if (effect && config().effects[effect.dataset.postEffect]) effect.querySelector("details").open = true;
      syncValues(); refresh();
    },
    render(data) {
      clearUndo();
      bootstrap = data;
      if (destination && destination.kind !== config().mediaType) resetOverwrite();
      sliders("#post-colors", data.postFields.colors, "post.colors"); sliders("#post-low", data.postFields.low, "post");
      sliders("#post-audio-level", [{ key: "audioLevel", label: "Background level (%)", min: 0, max: 100, step: 1 }], "post");
      sliders("#post-deflicker", [{ key: "deflickerStrength", label: "Strength", min: 1, max: 100, step: 1 }], "post");
      sliders("#post-motionBlur", [{ key: "shutterAngle", label: "Shutter angle (°)", min: 1, max: 360, step: 1 }], "post");
      sliders("#post-filmGrain", [{ key: "grainAmount", label: "Amount", min: 1, max: 100, step: 1 }], "post");
      sliders("#post-watermark-size", [
        { key: "watermarkSize", label: "Width (%)", min: 1, max: 100, step: 1 },
        { key: "watermarkOffset", label: "Offset toward center (%)", min: 0, max: 100, step: 1 },
      ], "post");
      const value = config(), catalog = data.catalog;
      renderUpscaleModels();
      const scale = $("#post-scale"); scale.value = value.scale; value.scale = scale.valueAsNumber;
      for (const [id, options, selected] of [["#post-dit", catalog?.ditModels, value.ditModel], ["#post-vae", catalog?.upscaleVaes, value.vaeModel], ["#post-device", catalog?.devices, value.device], ["#post-look", Object.keys(data.postFields.looks), value.look]]) fillSelect(id, options || [], selected);
      syncValues(); refresh();
    },
    load,
    async transfer(file) {
      if (!(file instanceof Blob)) throw new Error("Attach an image or a video.");
      await load();
      if (!config()) throw new Error("Post Processing settings are unavailable.");
      if (busy) throw new Error("Wait for the current source to load.");
      if (!await attach(file, true)) throw new Error("The Post Processing source changed during the transfer.");
    },
    async prepare(snapshot) {
      const kind = snapshot.post.mediaType, source = sources[kind];
      if (!source || busy) throw new Error("Attach a source file first.");
      for (const key of Object.keys(snapshot.post.effects)) if (!compatible(key, kind)) snapshot.post.effects[key] = false;
      if (!snapshot.post.effects.enhanceAudio || !snapshot.post.audioLevel) snapshot.post.audioDescription = "";
      async function upload(media, file) {
        const blob = media === "image" ? await encodeImage(file.bitmap) : file.blob;
        const response = await fetch(`/api/post-upload?kind=${media}&panel=post`, { method: "POST", headers: { "Content-Type": blob.type || "application/octet-stream" }, body: blob, signal: AbortSignal.timeout(120_000) });
        const result = await response.json(); if (!response.ok) throw new Error(result.error || "Could not upload the source file.");
        return result.name;
      }
      const mark = sources.watermark;
      if (snapshot.post.effects.watermark && !mark) throw new Error("Choose a watermark image.");
      const watermark = snapshot.post.effects.watermark ? await upload("image", mark) : undefined;
      return { source: await upload(kind, source), sourceLabel: source.name, watermark };
    },
  };
}
