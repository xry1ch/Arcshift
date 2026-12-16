import { openImage, isImageFile, MAX_INPUT_BYTES } from "./image-input.js";
import { readDraftAsset, writeDraftAsset } from "./draft-media.js";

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
const EFFECTS = { upscale: "Upscale", colors: "Image Processing", finish: "Photo Finish", downgrade: "Low quality" };
const activeEffects = (value) => Object.keys(EFFECTS).filter((effect) => value?.effects?.[effect] && (value.mediaType === "image" || !["colors", "finish"].includes(effect)));

async function isVideoContainer(file) {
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

async function replaceFile({ kind, type, handle, file, hash }, output) {
  if (output?.type !== "output" || output.media_type !== kind) throw new Error("Missing processed file.");
  const response = await fetch(output.url, { cache: "no-store" });
  if (response.status !== 200) throw new Error("Could not read the processed file.");
  let blob = await response.blob();
  if (kind === "video") {
    if (!/\.mp4$/i.test(output.filename)) throw new Error("Missing processed MP4.");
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
  const sources = { image: null, video: null }, versions = { image: 0, video: 0 };
  const effectRows = $$("[data-post-effect]");
  const imageEffects = $("#post-image-effects");
  let busy = false, loaded = false, loadPromise, bootstrap;
  const config = () => getSettings()?.post;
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
      setControl(element, value);
    }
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
      : overwrite.checked ? "Overwrites the original after approval. Keep this tab open."
      : "The original stays unchanged.";
    $("#post-source-frame").hidden = !source;
    $("#post-source-image").hidden = !source || video;
    $("#post-source-video").hidden = !source || !video;
    $("#post-remove").hidden = !source;
    $("#post-pick-label").textContent = source ? "Change file" : video ? "Choose a video" : "Choose an image";
    $("#post-pick-hint").textContent = source ? "" : video ? "Drop here · Up to 256 MB" : "Drop or paste · Up to 16 MP";
    $("#post-pick-hint").hidden = !!source;
    $("#post-pick").disabled = busy; $("#post-remove").disabled = busy;
    for (const [kind, id] of [["image", "#post-source-image"], ["video", "#post-source-video"]]) {
      const url = sources[kind]?.url;
      if (url && $(id).getAttribute("src") !== url) $(id).src = url;
      if (!url) { if (kind === "video") $(id).pause(); $(id).removeAttribute("src"); }
    }
    if (!video) $("#post-source-video").pause();
    const width = video ? $("#post-source-video").videoWidth : source?.bitmap?.width, height = video ? $("#post-source-video").videoHeight : source?.bitmap?.height;
    if (source && width && height) {
      const short = Math.min(width, height), factor = Math.min(value.scale, 16384 / Math.max(width, height));
      const resolution = Math.max(16, 2 * Math.round(short * factor / 2));
      let w = Math.floor(width * resolution / short), h = Math.floor(height * resolution / short);
      if (Math.max(w, h) > 16384) { const cap = 16384 / Math.max(w, h); w = Math.round(w * cap); h = Math.round(h * cap); }
      $("#post-output-size").textContent = `${width} × ${height} → ≈ ${w} × ${h} px`;
    } else $("#post-output-size").textContent = source ? "Output size is calculated from the source when processing." : "Attach a source to see the output size.";
    $("#post-source-info").hidden = !source;
    $("#post-source-name").textContent = $("#post-source-name").title = source?.name ?? "";
    $("#post-source-details").textContent = !source ? "" : source.bitmap ? `${width} × ${height}` : `${(source.blob.size / 1024 / 1024).toFixed(1)} MB`;
    const active = activeEffects(value);
    imageEffects.inert = video;
    imageEffects.toggleAttribute("data-filtered", video);
    for (const row of effectRows) {
      row.toggleAttribute("data-active", active.includes(row.dataset.postEffect));
    }
    for (const element of $$("[data-post-video]")) element.hidden = !video;
    $("#post-seed-row").hidden = !active.some((effect) => effect === "upscale" || effect === "downgrade");
    const status = active.length ? `${active.length} ${active.length === 1 ? "effect" : "effects"} enabled · One job` : `Enable an effect to process this ${value.mediaType}.`;
    if ($("#post-stack-status").textContent !== status) $("#post-stack-status").textContent = status;
    const effectNodes = {
      upscale: ["SeedVR2VideoUpscaler", "SeedVR2LoadDiTModel", "SeedVR2LoadVAEModel", "GetImageSize", "ComfyMathExpression"],
      downgrade: [video ? "ArcshiftLowQualityVideo" : "ArcshiftLowQualityImage"],
      colors: ["ArcshiftImageProcessing"],
      finish: ["ArcshiftPhotoFinish"],
    };
    const required = active.flatMap((effect) => effectNodes[effect]);
    if (active.length) {
      if (video) {
        required.push("ArcshiftVideoApproval", "SaveVideo");
        if (active.includes("upscale")) required.push("GetVideoComponents", "CreateVideo");
      } else required.push("JoinImageWithAlpha", "ArcshiftImageApproval", "ArcshiftSaveImageMinimal");
    }
    const missing = bootstrap?.catalog ? required.filter((name) => !bootstrap.catalog.nodes.includes(name)) : [];
    $("#post-node-notice").hidden = !missing.length;
    $("#post-node-notice").textContent = missing.length ? `Restart ComfyUI to load: ${missing.join(", ")}.` : "";
    onBusyChange();
  }
  async function attach(file, transfer = false, handle = null) {
    if (!file || !config() || busy) return;
    const kind = isImageFile(file) ? "image" : "video", version = ++versions[kind];
    busy = true; error(); refresh();
    try {
      if (kind === "video" && (!file.size || file.size > 256 * 1024 * 1024)) throw new Error("Choose a video smaller than 256 MB.");
      if (kind === "video" && transfer && !await isVideoContainer(file)) throw new Error("Use an MP4, MOV, WebM, MKV or AVI video.");
      const image = kind === "image" ? await openImage(file) : { blob: file };
      image.handle = await handle;
      if (image.bitmap && (Math.min(image.bitmap.width, image.bitmap.height) < 16 || image.bitmap.width * image.bitmap.height > 16_000_000)) { image.bitmap.close(); throw new Error("Choose an image between 16 pixels per side and 16 MP."); }
      if (versions[kind] !== version) { image.bitmap?.close(); return; }
      config().mediaType = kind;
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
      for (const kind of ["image", "video"]) {
        const version = versions[kind];
        try {
          const item = await readDraftAsset(`post-${kind}`);
          if (item) { const image = kind === "image" ? await openImage(item.blob) : item; if (version === versions[kind]) replace(kind, { ...image, name: item.name }); else image.bitmap?.close(); }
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
  $("#post-remove").addEventListener("click", async () => {
    const kind = config().mediaType; versions[kind]++; error(); replace(kind, null);
    try { await writeDraftAsset(`post-${kind}`, null); } catch { error("Could not remove the stored source. Arcshift storage is unavailable."); }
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
  $("#post-reset").addEventListener("click", () => {
    resetOverwrite();
    getSettings().post = { ...structuredClone(bootstrap.defaults.post), mediaType: config().mediaType };
    for (const row of effectRows) row.querySelector("details").open = false;
    syncValues(); refresh(); onChange();
  });
  return {
    refresh, canProcess: () => !busy && (!overwrite.checked || !!destination) && !!sources[config()?.mediaType] && activeEffects(config()).length > 0,
    pauseSource: () => $("#post-source-video").pause(),
    replacement() {
      $("#post-replace-result").hidden = true;
      if (!overwrite.checked) return;
      const kind = config().mediaType, source = sources[kind], target = destination;
      if (target?.kind !== kind) throw new Error("Allow access to the original file first.");
      resetOverwrite();
      refresh();
      return async (output) => {
        const blob = await replaceFile(target, output);
        if (sources[kind] !== source) return;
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
    label: ({ post }) => `${post.mediaType === "video" ? "Video" : "Image"} · ${activeEffects(post).map((effect) => EFFECTS[effect]).join(" + ")}`,
    disabled: (element) => (config().mediaType === "video" && !!element.closest("[data-post-image-effect]"))
      || (config().mediaType !== "video" && !!element.closest("[data-post-video]"))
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
      if (path === "post.mediaType") { resetOverwrite(); $("#post-replace-result").hidden = true; error(); }
      if (path === "post.look") [config().blur, config().blockiness, config().noise, config().motion_smearing] = bootstrap.postFields.looks[config().look];
      const effect = effectRows.find((row) => path === `post.effects.${row.dataset.postEffect}`);
      if (effect && config().effects[effect.dataset.postEffect]) effect.querySelector("details").open = true;
      syncValues(); refresh();
    },
    render(data) {
      bootstrap = data;
      if (destination && destination.kind !== config().mediaType) resetOverwrite();
      sliders("#post-colors", data.postFields.colors, "post.colors"); sliders("#post-low", data.postFields.low, "post");
      const value = config(), catalog = data.catalog;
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
      if (kind === "video") Object.assign(snapshot.post.effects, { colors: false, finish: false });
      const blob = kind === "image" ? await encodeImage(source.bitmap) : source.blob;
      const response = await fetch(`/api/post-upload?kind=${kind}&panel=post`, { method: "POST", headers: { "Content-Type": kind === "image" ? "image/png" : blob.type || "application/octet-stream" }, body: blob, signal: AbortSignal.timeout(120_000) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Could not upload the source file.");
      return { source: result.name, sourceLabel: source.name };
    },
  };
}
