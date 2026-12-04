import { openImage, isImageFile } from "./image-input.js";
import { videoDimensions, videoFrames } from "./video-size.js";
import { readDraftAsset, writeDraftAsset } from "./draft-media.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const FIRST_FRAME = "video-first-frame", ENHANCE_REFERENCE = "video-enhance-reference";
const megapixelsFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

async function uploadImage(image, label, enhance = false) {
  const canvas = Object.assign(document.createElement("canvas"), { width: image.bitmap.width, height: image.bitmap.height });
  canvas.getContext("2d").drawImage(image.bitmap, 0, 0);
  const blob = await new Promise((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error(`Could not prepare the ${label}.`)), "image/png"));
  const uploadUrl = "/api/post-upload?kind=image&panel=video";
  const response = await fetch(enhance ? `${uploadUrl}&purpose=enhance` : uploadUrl, { method: "POST", headers: { "Content-Type": "image/png" }, body: blob, signal: AbortSignal.timeout(120_000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Could not upload the ${label}.`);
  return result;
}

export function createVideoMedia({ getSettings, isActive, onChange, onBusyChange, fillSelect, setControl }) {
  let source, busy = false, version = 0, loading;
  let reference, referenceBusy = false, referenceVersion = 0;
  const config = () => getSettings();
  function error(message = "", selector = "#video-media-error") { $(selector).textContent = message; $(selector).hidden = !message; }
  const referenceError = (message) => error(message, "#video-enhance-reference-error");
  function replace(next) {
    source?.bitmap.close(); if (source?.url) URL.revokeObjectURL(source.url);
    source = next ? { ...next, url: URL.createObjectURL(next.blob) } : null;
    refresh();
  }
  function refresh() {
    const value = config(); if (!value) return;
    $("#video-duration-value").value = `${value.duration} s`;
    $("#video-duration").setAttribute("aria-valuetext", `${value.duration} seconds`);
    $("#video-duration").style.setProperty("--range-fill", `${(value.duration - 1) / 15 * 100}%`);
    $("#video-image-body").hidden = value.mode !== "i2va";
    $("#video-text-hint").hidden = value.mode !== "t2va";
    $("#video-thumbnail").hidden = !source; $("#video-image-placeholder").hidden = !!source;
    $("#video-remove").hidden = !source; $("#video-remove").disabled = busy; $("#video-image-pick").disabled = busy;
    $("#video-image-pick").setAttribute("aria-busy", String(busy));
    if (source && $("#video-thumbnail").getAttribute("src") !== source.url) $("#video-thumbnail").src = source.url;
    if (!source) $("#video-thumbnail").removeAttribute("src");
    $("#video-source-name").textContent = source ? `${source.name} · ${source.bitmap.width} × ${source.bitmap.height}` : "";
    for (const element of $$("[data-video-size]")) element.hidden = element.dataset.videoSize !== value.scaleMode;
    const megapixels = $("#video-megapixels"), minMP = Number(megapixels.min), maxMP = Number(megapixels.max);
    const megapixelsLabel = `${megapixelsFormat.format(value.megapixels)} MP`;
    const megapixelsOutput = $("#video-megapixels-value");
    megapixelsOutput.value = megapixelsLabel;
    megapixelsOutput.title = value.megapixels > maxMP ? `Saved value. The slider sets up to ${megapixelsFormat.format(maxMP)} MP.` : "";
    megapixels.setAttribute("aria-valuetext", `${megapixelsLabel}${megapixelsOutput.title ? `. ${megapixelsOutput.title}` : ""}`);
    megapixels.style.setProperty("--range-fill", `${(megapixels.valueAsNumber - minMP) / (maxMP - minMP) * 100}%`);
    const presets = $("#video-resolution-preset"), selected = `${value.width},${value.height}`;
    presets.value = [...presets.options].some((option) => option.value === selected) ? selected : "";
    const size = videoDimensions(value, source?.bitmap);
    $("#video-dimensions").textContent = value.mode === "i2va" && !source && value.scaleMode === "mp" ? "Attach a first frame to use its aspect ratio." : size && Number.isFinite(size.width + size.height) ? `${size.width} × ${size.height} px` : "Choose a valid video size.";
    const frames = videoFrames(value.duration);
    $("#video-timing").textContent = Number.isFinite(frames) ? `Output: ~${(frames / 24).toFixed(2)} s at 24 fps` : "";
    onBusyChange();
  }
  async function readAttachment(file) {
    const image = await openImage(file);
    if (image.bitmap.width * image.bitmap.height > 16_000_000 || Math.min(image.bitmap.width, image.bitmap.height) < 16) {
      image.bitmap.close();
      throw new Error("Choose an image between 16 pixels per side and 16 MP.");
    }
    return { ...image, name: file.name || "Image" };
  }
  async function attach(file) {
    if (!file || !isImageFile(file) || busy || !config()) return;
    const current = ++version; busy = true; error(); refresh();
    try {
      const image = await readAttachment(file);
      if (current !== version) { image.bitmap.close(); return; }
      replace(image); onChange();
      try { await writeDraftAsset(FIRST_FRAME, { blob: image.blob, name: source.name }); } catch { error("Arcshift storage is unavailable. This image is available for this session."); }
    } catch (failure) { error(failure.message); }
    finally { busy = false; refresh(); }
  }
  async function transfer(file, prompt) {
    if (busy) throw new Error("Wait for the current first frame to finish opening.");
    version++; busy = true; refresh();
    let image;
    try {
      image = await readAttachment(file);
      const animationDraft = { id: crypto.randomUUID(), prompt };
      try { await writeDraftAsset(FIRST_FRAME, { blob: image.blob, name: image.name, animationDraft }); }
      catch { throw new Error("Could not copy the first frame. Check that Arcshift storage is available."); }
      error(); replace({ ...image, animationDraft });
      image = null;
    } finally { image?.bitmap.close(); busy = false; refresh(); }
  }
  async function restoreSource() {
    if (source) return;
    const current = version;
    try {
      const item = await readDraftAsset(FIRST_FRAME);
      if (item) {
        const image = await openImage(item.blob);
        if (current === version) replace({ ...image, name: item.name, animationDraft: item.animationDraft });
        else image.bitmap.close();
      }
    } catch { error("Could not restore the first frame. Attach it again."); }
    refresh();
  }
  const referencePicker = $("#video-enhance-reference-pick"), referenceFile = $("#video-enhance-reference-file");
  const referenceRemove = $("#video-enhance-reference-remove");
  function replaceReference(image) {
    reference?.bitmap.close();
    if (reference) URL.revokeObjectURL(reference.url);
    reference = image ? { ...image, url: URL.createObjectURL(image.blob) } : null;
    const thumbnail = $("#video-enhance-reference-thumbnail"), name = $("#video-enhance-reference-name");
    thumbnail.hidden = name.hidden = referenceRemove.hidden = !reference;
    $("#video-enhance-reference-placeholder").hidden = !!reference;
    if (reference) thumbnail.src = reference.url;
    else thumbnail.removeAttribute("src");
    name.textContent = reference?.name || "";
  }
  async function attachReference(file) {
    if (!file || referenceBusy || config()?.mode !== "t2va") return;
    referenceVersion++; referenceBusy = true; referenceRemove.disabled = referencePicker.disabled = true;
    referencePicker.setAttribute("aria-busy", "true"); referenceError(); onBusyChange();
    try {
      const image = await readAttachment(file);
      replaceReference(image);
      try { await writeDraftAsset(ENHANCE_REFERENCE, { blob: image.blob, name: image.name }); }
      catch { referenceError("Arcshift storage is unavailable. This image is available for this session."); }
    } catch (failure) { referenceError(failure.message); }
    finally {
      referenceBusy = false; referenceRemove.disabled = referencePicker.disabled = false;
      referencePicker.removeAttribute("aria-busy"); onBusyChange();
    }
  }
  async function restoreReference() {
    const current = referenceVersion;
    try {
      const item = await readDraftAsset(ENHANCE_REFERENCE);
      if (!item) return;
      const image = await openImage(item.blob);
      if (current === referenceVersion) replaceReference({ ...image, name: item.name });
      else image.bitmap.close();
    } catch { if (current === referenceVersion) referenceError("Could not restore the Enhance reference. Attach it again."); }
  }
  referencePicker.addEventListener("click", () => referenceFile.click());
  referenceFile.addEventListener("change", () => { attachReference(referenceFile.files[0]); referenceFile.value = ""; });
  referenceRemove.addEventListener("click", async () => {
    referenceVersion++; replaceReference(null); referenceError(); referencePicker.focus();
    try { await writeDraftAsset(ENHANCE_REFERENCE, null); }
    catch { referenceError("Could not remove the stored reference. Arcshift storage is unavailable."); }
  });
  referencePicker.addEventListener("paste", (event) => {
    const image = [...event.clipboardData.files].find(isImageFile);
    if (image) { event.preventDefault(); event.stopPropagation(); attachReference(image); }
  });
  $("#video-image-pick").addEventListener("click", () => $("#video-image-file").click());
  $("#video-resolution-preset").addEventListener("change", (event) => {
    if (!event.target.value || !config()) return;
    [config().width, config().height] = event.target.value.split(",").map(Number);
    $("#video-width").value = config().width; $("#video-height").value = config().height;
    onChange();
  });
  $("#video-image-file").addEventListener("change", (event) => { attach(event.target.files[0]); event.target.value = ""; });
  $("#video-remove").addEventListener("click", async () => {
    version++; replace(null);
    try { await writeDraftAsset(FIRST_FRAME, null); } catch { error("Could not remove the stored image. Arcshift storage is unavailable."); }
  });
  for (const [picker, attachFile] of [[$("#video-image-pick"), attach], [referencePicker, attachReference]]) {
    picker.addEventListener("dragover", (event) => { event.preventDefault(); picker.classList.add("drag-over"); });
    picker.addEventListener("dragleave", () => picker.classList.remove("drag-over"));
    picker.addEventListener("drop", (event) => { event.preventDefault(); picker.classList.remove("drag-over"); attachFile(event.dataTransfer.files[0]); });
  }
  document.addEventListener("paste", (event) => {
    if (!isActive() || config()?.mode !== "i2va" || document.querySelector("dialog[open]")) return;
    const image = [...event.clipboardData.files].find(isImageFile); if (image) { event.preventDefault(); attach(image); }
  });
  return {
    refresh, transfer, animationDraft: () => source?.animationDraft,
    hasSource: () => config()?.mode === "t2va" || !!source, isBusy: () => busy || (config()?.mode === "t2va" && referenceBusy),
    disabled: (element) => (element.dataset.setting === "megapixels" && config().scaleMode !== "mp") || (["width", "height"].includes(element.dataset.setting) && config().scaleMode !== "dimensions") || (element.dataset.setting === "seed" && config().randomSeed),
    render(data) {
      const value = config(), catalog = data.catalog;
      const duration = $("#video-duration"); duration.value = value.duration; value.duration = duration.valueAsNumber;
      for (const [id, options, selected] of [["#sampler", catalog?.samplers, value.sampler], ["#scheduler", catalog?.schedulers, value.scheduler], ["#video-model", catalog?.models, value.model], ["#video-text-encoder", catalog?.textEncoders, value.textEncoder], ["#video-vae", catalog?.vaes, value.vae], ["#video-audio-vae", catalog?.audioVaes, value.audioVae]]) fillSelect(id, options || [], selected);
      for (const element of $$("[data-setting]")) setControl(element, value[element.dataset.setting]);
      refresh();
    },
    load: () => loading ??= Promise.all([restoreSource(), restoreReference()]),
    async prepare(snapshot, enhance) {
      if (snapshot.mode === "t2va") {
        if (!enhance || !reference) return {};
        const context = await uploadImage(reference, "Enhance reference", true);
        return { enhanceReference: context.name };
      }
      if (!source || busy) throw new Error("Attach a first-frame image.");
      const firstFrame = source;
      const frame = await uploadImage(firstFrame, "first frame");
      return { source: frame.name, sourceType: frame.type, sourceLabel: firstFrame.name };
    },
  };
}
