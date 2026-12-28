import { openImage, isImageFile } from "./image-input.js";
import { videoDimensions, videoFrames, maxExtension, extensionFrames, MAX_VIDEO_SECONDS, REFERENCE_LIMITS, REFERENCE_QUALITIES, referenceTags } from "./video-size.js";
import { readDraftAsset, writeDraftAsset } from "./draft-media.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const FIRST_FRAME = "video-first-frame", ENHANCE_REFERENCE = "video-enhance-reference";
const megapixelsFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const profiles = {
  Fast: { steps: 8, sparseRatio: 0.9, h3Cache: true },
  Balanced: { steps: 13, sparseRatio: 0.85, h3Cache: true },
  Quality: { steps: 16, sparseRatio: 0.75, h3Cache: false },
};
const qualityHints = {
  fast: "320 px short edge · Motion cues",
  balanced: "448 px short edge · Motion and scene detail",
  quality: "576 px short edge · Finer details",
  native: "768 px short edge · Standard H3 detail",
};

async function uploadImage(image, label, purpose = "") {
  const canvas = Object.assign(document.createElement("canvas"), { width: image.bitmap.width, height: image.bitmap.height });
  canvas.getContext("2d").drawImage(image.bitmap, 0, 0);
  const blob = await new Promise((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error(`Could not prepare the ${label}.`)), "image/png"));
  return uploadVideoAsset(blob, "image", label, purpose);
}

export async function uploadVideoAsset(blob, kind, label, purpose) {
  const url = "/api/post-upload?" + new URLSearchParams({ kind, panel: "video", purpose });
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": blob.type || "application/octet-stream" }, body: blob, signal: AbortSignal.timeout(120_000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Could not upload the ${label}.`);
  return result;
}

export function insertDirection(text) {
  const prompt = $("#prompt");
  const space = prompt.selectionStart && !/\s/.test(prompt.value[prompt.selectionStart - 1]) ? " " : "";
  prompt.setRangeText(space + text + " ", prompt.selectionStart, prompt.selectionEnd, "end");
  prompt.dispatchEvent(new Event("input", { bubbles: true }));
  prompt.focus();
}

export function createVideoMedia({ getSettings, isActive, onChange, onBusyChange, fillSelect, setControl, previewVoice }) {
  let source, busy = false, version = 0, loading;
  let reference, referenceBusy = false, referenceVersion = 0;
  const frames = { "last-frame": null, "ref-first-frame": null };
  let references = [], mediaBusy = false, catalog;
  let identityPictures = [], identityPhoto;
  const config = () => getSettings();
  const characterFrame = (settings) => settings?.mode === "ref2va" && settings.characterFirstFrame && identityPhoto;
  const firstFrame = () => characterFrame(config()) || frames["ref-first-frame"];
  const allTags = () => referenceTags([...identityPictures, ...references]);
  const imageCount = (items) => identityPictures.length + items.filter(item => item.kind === "image").length;
  const profileControls = $("#video-profiles");
  profileControls.onchange = event => applyProfile(profiles[event.target.value]);
  function applyProfile(profile) {
    Object.assign(config(), profile);
    for (const [key, value] of Object.entries(profile)) {
      for (const control of $$('[data-setting="' + key + '"]')) setControl(control, value);
    }
    onChange();
  }
  const identityHint = () => !catalog?.nodes.includes("ArcshiftH3Identity") ? "Restart ComfyUI through Arcshift to use Identity only."
    : !catalog.maskModels?.length ? "Install SAM3 for Identity only, then refresh the connection." : "";
  const supportsQuality = (value) => value === "native" || catalog?.referenceQualities?.includes(value);
  function referenceProblem() {
    if (!catalog?.nodes.includes("MiniMaxH3ReferenceToVideo")) return "Update ComfyUI to use REF2VA.";
    if (!config()?.refModel) return "Add a MiniMax H3 REF2VA model and refresh the connection.";
    if (config()?.mode === "ref2va" && imageCount(references) > REFERENCE_LIMITS.image) {
      return "Use up to 9 images including the character. Remove images or switch the character to Mosaic.";
    }
    if (firstFrame() && !catalog.nodes.includes("MiniMaxH3AddGuide")) return "Update ComfyUI or remove the first frame to use REF2VA.";
    if (references.some((item) => item.kind === "video" && (!catalog.nodes.includes("ArcshiftH3VideoReference") || !supportsQuality(item.quality ?? "native")))) {
      return "Restart ComfyUI through Arcshift to use these video settings.";
    }
    return references.some((item) => item.identityOnly) ? identityHint() : "";
  }
  function error(message = "", selector = "#video-media-error") { $(selector).textContent = message; $(selector).hidden = !message; }
  const referenceError = (message) => error(message, "#video-enhance-reference-error");
  function replace(next) {
    source?.bitmap.close(); if (source?.url) URL.revokeObjectURL(source.url);
    source = next ? { ...next, url: URL.createObjectURL(next.blob) } : null;
    refresh();
  }
  function refresh() {
    const value = config(); if (!value) return;
    const profile = Object.keys(profiles).find((key) => Object.entries(profiles[key]).every(([k, v]) => value[k] === v));
    if (!profile) profileControls.removeAttribute("data-tab-indicator");
    for (const input of profileControls.querySelectorAll("input")) {
      if (input.checked !== (input.value === profile)) setControl(input, profile);
    }
    $("#video-profile-info").textContent = `${profile ?? "Custom"} · ${value.steps} steps · ${value.sparseRatio} sparse · cache ${value.h3Cache ? "on" : "off"}. New shots only.`;
    const duration = $("#video-duration");
    const context = $("#continue-video").checked ? Number($("#continuation-context").value) : 0;
    duration.max = context ? maxExtension(context) : MAX_VIDEO_SECONDS;
    duration.value = value.duration;
    value.duration = duration.valueAsNumber;
    duration.closest(".scale-slider").querySelector(".scale-labels span:last-child").textContent = duration.max + " s";
    $("#video-duration-value").value = `${value.duration} s`;
    const cue = $("#shot-time");
    if (cue.max !== String(value.duration)) { cue.max = value.duration; cue.oninput(); }
    duration.setAttribute("aria-valuetext", `${value.duration} seconds`);
    duration.style.setProperty("--range-fill", `${(value.duration - 1) / (duration.max - 1) * 100}%`);
    $("#video-image-body").hidden = value.mode !== "i2va";
    $("#video-reference-body").hidden = value.mode !== "ref2va";
    renderFrame("ref-first-frame", firstFrame());
    const refHint = $("#video-ref-hint");
    refHint.textContent = referenceProblem() || (!/ref2va/i.test(value.refModel) ? "Check that this custom model supports REF2VA." : "");
    refHint.hidden = !refHint.textContent;
    $("#video-text-hint").hidden = value.mode !== "t2va";
    $("#video-base-hint").hidden = !catalog || !!catalog.models.length || value.mode === "ref2va";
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
    $("#video-dimensions").classList.toggle("sr-only", value.scaleMode === "dimensions");
    const size = videoDimensions(value, value.mode === "ref2va" ? firstFrame() : source?.bitmap);
    $("#video-dimensions").textContent = value.mode === "i2va" && !source && value.scaleMode === "mp" ? "Attach a first frame to use its aspect ratio." : size && Number.isFinite(size.width + size.height) ? `${size.width} × ${size.height} px` : "Choose a valid video size.";
    const frameCount = context ? extensionFrames(value.duration, context) - context : videoFrames(value.duration);
    $("#video-timing").textContent = Number.isFinite(frameCount) ? `${context ? "Adds" : "Output"} ~${(frameCount / 24).toFixed(2)} s at 24 fps` : "";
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
  const refError = (message = "") => error(message, "#video-ref-error");
  function showFrame(slot, image) {
    if (frames[slot]) URL.revokeObjectURL(frames[slot].url);
    frames[slot] = image && { ...image, url: URL.createObjectURL(image.blob) };
    renderFrame(slot, frames[slot]);
  }
  function renderFrame(slot, image) {
    const framePicker = $("#" + slot + "-pick");
    const thumbnail = framePicker.querySelector("img");
    thumbnail.hidden = $("#" + slot + "-remove").hidden = !image;
    framePicker.querySelector("span").hidden = !!image;
    if (!image) thumbnail.removeAttribute("src");
    else if (thumbnail.getAttribute("src") !== image.url) thumbnail.src = image.url;
  }
  function referenceControls(row, item, index) {
    const photo = item.kind === "image";
    const key = photo ? "identityOnly" : "soundtrack";
    const label = document.createElement("label");
    label.className = "module-heading video-ref-toggle";
    label.innerHTML = '<span></span><span class="switch"><input type="checkbox"><span></span></span>';
    label.firstChild.textContent = photo ? "Identity only" : "Use soundtrack";
    const toggle = label.querySelector("input");
    toggle.checked = !!item[key];
    toggle.disabled = photo && !toggle.checked && !!identityHint();
    toggle.onchange = () => {
      item[key] = toggle.checked;
      if (!photo || identityHint()) renderReferences();
      saveReferences(); refresh();
    };
    const hint = document.createElement("p");
    hint.className = "input-hint";
    hint.id = "video-ref-info-" + index;
    if (photo) {
      toggle.setAttribute("aria-describedby", hint.id);
      hint.textContent = identityHint() || "Isolate the largest person on a neutral background before generation.";
      label.title = hint.textContent;
      hint.hidden = !identityHint();
      row.append(label, hint);
      return;
    }
    const heading = document.createElement("h3");
    heading.textContent = "Reference quality";
    const group = document.createElement("div");
    group.className = "segment-options";
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", heading.textContent + " for " + item.name);
    group.setAttribute("aria-describedby", hint.id);
    const describe = () => {
      hint.textContent = catalog?.referenceQualities?.length
        ? "Up to " + qualityHints[item.quality ?? "native"] + ". Output size stays the same."
        : "Restart ComfyUI through Arcshift to change reference quality.";
    };
    for (const value of REFERENCE_QUALITIES) {
      const option = document.createElement("label");
      const input = document.createElement("input"), caption = document.createElement("span");
      input.type = "radio"; input.name = "reference-quality-" + index; input.value = value;
      input.checked = value === (item.quality ?? "native");
      input.disabled = !supportsQuality(value);
      caption.textContent = value[0].toUpperCase() + value.slice(1);
      option.append(input, caption);
      group.append(option);
    }
    group.onchange = ({ target }) => {
      item.quality = target.value;
      describe(); saveReferences(); refresh();
    };
    describe();
    row.append(heading, group, hint, label);
  }
  function renderReferences() {
    const tags = allTags().slice(identityPictures.length);
    const remaining = Math.max(0, REFERENCE_LIMITS.image - imageCount(references));
    $("#video-ref-pick small").textContent = identityPictures.length
      ? `${remaining} image ${remaining === 1 ? "slot" : "slots"} left · 3 videos · 3 audio files`
      : "9 images, 3 videos and 3 audio files";
    $("#video-ref-help").hidden = !references.length;
    $("#video-ref-list").classList.toggle("photo-grid", references.filter((item) => item.kind === "image").length > 1);
    $("#video-ref-list").replaceChildren(...references.map((item, index) => {
      const row = document.createElement("div");
      row.className = "video-ref-row";
      const media = document.createElement(item.kind === "image" ? "img" : item.kind);
      media.src = item.url;
      media.setAttribute("aria-label", item.name);
      if (item.kind !== "image") { media.controls = true; media.preload = "metadata"; }
      const name = document.createElement("small");
      name.textContent = name.title = item.name;
      const tools = document.createElement("div");
      tools.className = "video-ref-tools";
      for (const tag of tags[index]) {
        const button = document.createElement("button");
        button.type = "button"; button.className = "text-button";
        button.textContent = tag; button.title = "Insert into prompt";
        button.onclick = () => insertDirection(tag);
        tools.append(button);
      }
      const remove = document.createElement("button");
      remove.type = "button"; remove.textContent = "×"; remove.className = "ref-remove";
      remove.title = "Remove " + item.name;
      remove.setAttribute("aria-label", "Remove " + item.name);
      remove.onclick = () => {
        if (mediaBusy) return;
        URL.revokeObjectURL(item.url);
        references.splice(index, 1);
        refError(); renderReferences(); saveReferences(); refresh();
      };
      tools.append(remove);
      row.append(tools, media);
      media.title = item.name;
      if (item.kind !== "image") row.append(name);
      if (item.kind !== "audio") referenceControls(row, item, index);
      return row;
    }));
  }
  async function saveReferences() {
    try { await writeDraftAsset("video-references", references.map(({ url, ...item }) => item)); }
    catch { refError("Could not save references. They are available for this session."); }
  }
  async function addMedia(files, slot) {
    if (mediaBusy || !files.length) return;
    mediaBusy = true; onBusyChange();
    const report = slot === "last-frame" ? error : refError;
    report();
    try {
      if (slot) {
        if (!isImageFile(files[0])) throw new Error("Choose an image for this frame.");
        const { blob, name, bitmap } = await readAttachment(files[0]);
        const frame = { blob, name, width: bitmap.width, height: bitmap.height };
        bitmap.close();
        showFrame(slot, frame);
        if (slot === "ref-first-frame" && characterFrame(config())) disableCharacterFrame();
        await writeDraftAsset("video-" + slot, frame);
        return;
      }
      const pending = [...references];
      let total = pending.reduce((size, item) => size + item.blob.size, 0);
      for (const file of files) {
        const kind = isImageFile(file) ? "image" : /\.(wav|mp3|flac)$/i.test(file.name) ? "audio" : "video";
        const count = kind === "image" ? imageCount(pending) : pending.filter(item => item.kind === kind).length;
        if (count >= REFERENCE_LIMITS[kind]) {
          if (kind === "image" && identityPictures.length) throw new Error("Use up to 9 images including the character.");
          throw new Error(`Use up to ${REFERENCE_LIMITS[kind]} ${kind} references.`);
        }
        if (kind === "video" && !/\.(mp4|mov|webm|mkv|avi)$/i.test(file.name)) throw new Error("Choose an image, MP4, MOV, WebM, MKV, AVI, MP3, FLAC or WAV.");
        if (kind === "audio" && file.size > 64 * 1024 ** 2) throw new Error("Use audio files up to 64 MB.");
        let blob = file;
        if (kind === "image") {
          const image = await readAttachment(file);
          blob = image.blob; image.bitmap.close();
        }
        total += blob.size;
        if (total > 256 * 1024 ** 2) throw new Error("Keep all references together under 256 MB.");
        pending.push({ kind, blob, name: file.name });
      }
      references = pending.map((item) => item.url ? item : { ...item, url: URL.createObjectURL(item.blob) });
      renderReferences(); await saveReferences();
      return true;
    } catch (failure) { report(failure.message); }
    finally { mediaBusy = false; refresh(); }
  }
  const dialogue = $("#dialogue-dialog"), form = $("#dialogue-form"), fields = form.elements;
  const voice = fields.voice, recording = fields.recording, notice = $("#dialogue-error");
  function dialogueText(tag) {
    const speaker = fields.speaker.value.trim() || "The speaker";
    const language = fields.language.value.trim();
    return [
      fields.scene.value.trim(),
      tag && `Use ${tag} to guide the vocal timbre of ${speaker} without copying the recording.`,
      `${speaker} says <d>${language ? "[" + language + "] " : ""}${fields.line.value}</d>.`,
      fields.tone.value.trim() && `Delivery: ${fields.tone.value.trim()}`,
      fields.ambience.value.trim() && `Soundscape: ${fields.ambience.value.trim()}`,
    ].filter(Boolean).join("\n");
  }
  function voiceTag() {
    if (!voice.value) return "";
    if (voice.value !== "new") return referenceTags(references)[Number(voice.value)][0];
    return referenceTags([...references, { kind: "audio" }]).at(-1)[0];
  }
  function updateDialogue() {
    const upload = voice.value === "new";
    $("#dialogue-upload").hidden = !upload;
    recording.required = upload;
    $("#dialogue-text").textContent = dialogueText(voiceTag());
    const canPreview = catalog?.nodes.includes("ArcshiftH3DialoguePreview") && (voice.value || catalog.models.length);
    $("#generate-dialogue").disabled = !canPreview;
    $("#voice-help").textContent = (voice.value ? "Inserting a voice switches to REF2VA with your existing references. " :
      voice.disabled ? "Add an H3 REF2VA model to use a recording. " : "") + (canPreview
      ? `Voice preview runs H3 at 512 × 512 for ${config().duration} s and returns temporary audio only.`
      : !catalog?.nodes.includes("ArcshiftH3DialoguePreview") ? "Restart ComfyUI through Arcshift to preview voices." : "Choose a voice for REF2VA preview.");
  }
  $("#open-dialogue").onclick = () => {
    notice.hidden = true;
    const selected = voice.selectedOptions[0]?.text;
    voice.replaceChildren(new Option("No voice reference", ""));
    const tags = referenceTags(references);
    references.forEach((item, i) => {
      if (item.kind === "audio") voice.add(new Option(`${tags[i][0]} · ${item.name}`, i));
    });
    if (voice.options.length <= REFERENCE_LIMITS.audio) voice.add(new Option("Add a recording…", "new"));
    voice.disabled = !!referenceProblem();
    if (!voice.disabled) voice.value = [...voice.options].find((item) => item.text === selected)?.value ?? "";
    updateDialogue(); dialogue.showModal();
  };
  // Pressing Enter in a text field should never queue an H3 run.
  form.onkeydown = (event) => {
    if (event.key === "Enter" && event.target.type === "text") event.preventDefault();
  };
  form.oninput = updateDialogue;
  dialogue.oncancel = (event) => { if (form.inert) event.preventDefault(); };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (form.inert) return;
    notice.hidden = form.inert = true;
    try {
      if (!fields.line.value.trim()) throw new Error("Write a spoken line first.");
      const upload = voice.value === "new", tag = voiceTag();
      const blob = upload ? recording.files[0] : tag ? references[Number(voice.value)].blob : null;
      if (upload && (!/\.(wav|mp3|flac)$/i.test(blob.name) || blob.size > 64 * 1024 ** 2)) throw new Error("Choose a WAV, MP3 or FLAC up to 64 MB.");
      if (event.submitter?.value === "preview") {
        const values = { ...structuredClone(config()), panel: "video", dialoguePreview: true, mode: tag ? "ref2va" : "t2va",
          prompt: dialogueText(tag && "<Audio 1>"), queueLabel: "Voice preview", scaleMode: "dimensions", width: 512, height: 512,
          enhanceTextEnabled: false, enhanceRefEnabled: false };
        if (blob) {
          const { name } = await uploadVideoAsset(blob, "audio", "voice", "reference");
          values.references = [{ name, kind: "audio" }];
        }
        await previewVoice(values);
        dialogue.close();
      } else {
        const prompt = dialogueText(tag);
        if (upload && !await addMedia([blob])) throw new Error("Could not add the recording. Check your reference limits.");
        if (tag) $('#video-mode [value="ref2va"]').click();
        dialogue.close();
        insertDirection(prompt);
        form.reset();
      }
    } catch (failure) { notice.textContent = failure.message; notice.hidden = false; }
    finally { form.inert = false; }
  };
  async function restoreMedia() {
    try {
      for (const slot of Object.keys(frames)) {
        const image = await readDraftAsset("video-" + slot);
        if (image) showFrame(slot, image);
      }
      references = ((await readDraftAsset("video-references")) || []).map((item) => ({ ...item, url: URL.createObjectURL(item.blob) }));
      renderReferences(); refresh();
    } catch { refError("Could not restore the video references."); }
  }
  function disableCharacterFrame() {
    config().characterFirstFrame = false;
    $("#video-character-frame input").checked = false;
    onChange();
  }
  for (const slot of [...Object.keys(frames), null]) {
    const picker = slot ? $("#" + slot + "-pick") : $("#video-ref-pick");
    const field = slot ? $("#" + slot + "-file") : $("#video-ref-files");
    if (slot) $("#" + slot + "-remove").onclick = async () => {
      if (mediaBusy) return;
      if (slot === "ref-first-frame" && characterFrame(config())) return disableCharacterFrame();
      const report = slot === "last-frame" ? error : refError;
      showFrame(slot, null); report(); refresh();
      try { await writeDraftAsset("video-" + slot, null); } catch { report("Could not remove the stored frame."); }
    };
    picker.onclick = () => field.click();
    field.onchange = () => { addMedia([...field.files], slot); field.value = ""; };
    picker.ondragover = (event) => { event.preventDefault(); picker.classList.add("drag-over"); };
    picker.ondragleave = () => picker.classList.remove("drag-over");
    picker.ondrop = (event) => { event.preventDefault(); picker.classList.remove("drag-over"); addMedia([...event.dataTransfer.files], slot); };
    picker.onpaste = (event) => {
      if (event.clipboardData.files.length) { event.preventDefault(); event.stopPropagation(); addMedia([...event.clipboardData.files], slot); }
    };
  }
  async function uploadStill(item, label, purpose) {
    const image = await openImage(item.blob);
    try { return await uploadImage(image, label, purpose); }
    finally { image.bitmap.close(); }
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
    refresh, transfer, applyProfile, animationDraft: () => source?.animationDraft,
    setIdentityPictures(count, firstPhoto) {
      identityPhoto = firstPhoto;
      identityPictures = Array.from({ length: count }, () => ({ kind: "image" }));
      const tags = referenceTags(identityPictures).flat();
      const button = $("#video-character-tag");
      button.hidden = !count;
      button.textContent = count > 1 ? `Insert ${tags[0]} – ${tags.at(-1)}` : count ? `Insert ${tags[0]}` : "";
      button.onclick = () => insertDirection(tags.join(", "));
      renderReferences();
      refresh();
    },
    referenceTags: () => allTags().flat(),
    hasSource: () => config()?.mode === "ref2va" ? !!(references.length || identityPictures.length) && !referenceProblem()
      : !!catalog?.models?.length && (config()?.mode === "t2va" || !!source),
    isBusy: () => busy || mediaBusy || (config()?.mode === "t2va" && referenceBusy),
    disabled: (element) => (element.dataset.setting === "megapixels" && config().scaleMode !== "mp") || (["width", "height"].includes(element.dataset.setting) && config().scaleMode !== "dimensions") || (element.dataset.setting === "seed" && config().randomSeed),
    render(data) {
      const value = config();
      const changed = catalog !== data.catalog;
      catalog = data.catalog;
      if (changed && references.length) renderReferences();
      const canUnload = catalog?.nodes.includes("ArcshiftH3UnloadTextEncoder");
      $("#video-unload-encoder").hidden = !canUnload;
      $("#video-unload-hint").textContent = canUnload
        ? "Free encoder memory before sampling. New prompts may take longer to encode."
        : "Restart ComfyUI through Arcshift to enable text encoder unloading.";
      const canUnloadH3 = catalog?.nodes.includes("ArcshiftH3UnloadModel");
      $("#video-unload-h3").hidden = !canUnloadH3;
      $("#video-unload-h3-hint").hidden = !canUnload && !canUnloadH3;
      $("#video-unload-h3-hint").textContent = canUnloadH3
        ? "Free VRAM before decoding. The next shot may need to reload H3."
        : "Restart ComfyUI through Arcshift to enable H3 model unloading.";
      const refModels = catalog?.refModels ?? [];
      if (catalog && !catalog.models.length && refModels.length) value.mode = "ref2va";
      if (!refModels.includes(value.refModel)) value.refModel = refModels[0] || "";
      fillSelect("#video-ref-model", refModels, value.refModel);
      for (const [id, options, selected] of [["#sampler", catalog?.samplers, value.sampler], ["#scheduler", catalog?.schedulers, value.scheduler], ["#video-model", catalog?.models, value.model], ["#video-text-encoder", catalog?.textEncoders, value.textEncoder], ["#video-vae", catalog?.vaes, value.vae], ["#video-audio-vae", catalog?.audioVaes, value.audioVae]]) fillSelect(id, options || [], selected);
      for (const element of $$("[data-setting]")) setControl(element, value[element.dataset.setting]);
      refresh();
    },
    load: () => loading ??= Promise.all([restoreSource(), restoreReference(), restoreMedia()]),
    async prepare(snapshot, useVision) {
      if (snapshot.mode === "t2va") {
        if (!useVision || !reference) return {};
        const context = await uploadImage(reference, "Enhance reference", "enhance");
        return { enhanceReference: context.name };
      }
      if (snapshot.mode === "ref2va") {
        const problem = referenceProblem();
        if (problem) throw new Error(problem);
        const first = !characterFrame(snapshot) && frames["ref-first-frame"];
        const items = [];
        for (const { kind, blob, soundtrack, identityOnly, quality } of structuredClone(references)) {
          const asset = kind === "image" ? await uploadStill({ blob }, kind, "reference") : await uploadVideoAsset(blob, kind, kind, "reference");
          items.push({ kind, name: asset.name, soundtrack, identityOnly, quality });
        }
        const frame = first && await uploadStill(first, "first frame");
        return { references: items, source: frame?.name, sourceType: frame?.type, sourceLabel: first?.name };
      }
      if (!source || busy) throw new Error("Attach a first-frame image.");
      const firstFrame = source, last = frames["last-frame"];
      const frame = await uploadImage(firstFrame, "first frame");
      const end = last && await uploadStill(last, "last frame");
      return { source: frame.name, sourceType: frame.type, sourceLabel: firstFrame.name,
        ...(end && { lastFrame: end.name, lastFrameType: end.type }) };
    },
  };
}
