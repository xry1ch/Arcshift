import { isImageFile, openImage } from "./image-input.js";
import { png, uploadCharacterPng } from "./character-media.js";
import { readDraftAsset, writeDraftAsset } from "./draft-media.js";
import { createCoverEditor } from "./character-profiles.js";

const $ = (id) => document.getElementById(id);
const endpoint = "/api/character-swap/profiles";
const referencesKey = "character-swap-references";
const maxReferences = 4;
const maxIdentityPhotos = 6;

function icon(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("heading-icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", `#${id}`);
  svg.append(use);
  return svg;
}

function notice(id, message = "") {
  const element = $(id);
  element.textContent = message;
  element.hidden = !message;
}

function button(label, symbol, className, action) {
  const control = document.createElement("button");
  control.type = "button";
  control.className = className;
  control.setAttribute("aria-label", label);
  control.title = label;
  control.append(icon(symbol));
  control.addEventListener("click", action);
  return control;
}

export async function preparePhoto(file) {
  const { bitmap } = await openImage(file);
  try {
    const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(16, Math.round(bitmap.width * scale));
    const height = Math.max(16, Math.round(bitmap.height * scale));
    return await png(bitmap, width, height);
  } finally { bitmap.close(); }
}

function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read the prepared image."));
    reader.readAsDataURL(blob);
  });
}

function thumbnail(url, alt = "") {
  const image = document.createElement("img");
  image.src = url;
  image.alt = alt;
  image.decoding = "async";
  return image;
}

function photoTile(photo, label, remove, locked) {
  const tile = document.createElement("div");
  tile.className = "swap-photo";
  const control = button(`Remove ${label.toLowerCase()}`, "character-remove-icon", "swap-photo-remove", remove);
  control.disabled = locked;
  tile.append(thumbnail(photo.url, label), control);
  return tile;
}

function pictureBadge(number) {
  const badge = document.createElement("code");
  badge.className = "swap-picture-number";
  badge.textContent = `<Picture ${number}>`;
  return badge;
}

function attachFiles(input, dropZone, add) {
  input.addEventListener("change", () => {
    const files = [...input.files];
    input.value = "";
    if (files.length) void add(files);
  });
  dropZone.addEventListener("dragover", (event) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", ({ relatedTarget }) => {
    if (!dropZone.contains(relatedTarget)) dropZone.classList.remove("drag-over");
  });
  dropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropZone.classList.remove("drag-over");
    if (event.dataTransfer.files.length) void add([...event.dataTransfer.files]);
  });
}

export function createSwapReferences({ isActive, onChange }) {
  const grid = $("swap-references-grid");
  const input = $("swap-reference-files");
  let photos = [], loadPromise, loaded = false, opening = false, identityPictures = 1;

  function render() {
    const tiles = Array.from({ length: maxReferences }, (_, index) => {
      const photo = photos[index];
      if (photo) {
        const tile = photoTile(photo, `Reference ${index + 1}`, () => {
          notice("swap-refs-error");
          photos.splice(index, 1);
          URL.revokeObjectURL(photo.url);
          render();
          grid.querySelectorAll("button")[index]?.focus();
          void save();
        }, opening);
        tile.append(pictureBadge(index + identityPictures + 2));
        return tile;
      }
      const add = button(`Add reference ${index + 1}`, "character-add-icon", "swap-photo-add", () => input.click());
      add.disabled = !loaded || opening;
      return add;
    });
    grid.replaceChildren(...tiles);
    grid.setAttribute("aria-busy", String(opening));
    $("swap-refs-count").textContent = `${photos.length} / ${maxReferences}`;
    onChange();
  }

  async function save() {
    try { await writeDraftAsset(referencesKey, photos.map(({ blob }) => blob)); }
    catch { notice("swap-refs-error", "Could not keep these references after a reload."); }
  }

  attachFiles(input, grid, async (files) => {
    if (!loaded || opening || !isActive()) return;
    if (photos.length + files.length > maxReferences) { notice("swap-refs-error", "Add up to 4 references."); return; }
    opening = true; notice("swap-refs-error"); render();
    try {
      const blobs = await Promise.all(files.map(preparePhoto));
      photos.push(...blobs.map((blob) => ({ blob, url: URL.createObjectURL(blob) })));
      await save();
    } catch (failure) { notice("swap-refs-error", failure.message); }
    finally { opening = false; render(); }
  });

  return {
    load() {
      return loadPromise ||= (async () => {
        try {
          const saved = await readDraftAsset(referencesKey);
          if (Array.isArray(saved)) photos = saved.filter((blob) => blob instanceof Blob).slice(0, maxReferences)
            .map((blob) => ({ blob, url: URL.createObjectURL(blob) }));
        } catch { notice("swap-refs-error", "Could not restore the references. Add them again."); }
        loaded = true;
        render();
      })();
    },
    setIdentityPictures(count) {
      if (identityPictures === count) return;
      identityPictures = count;
      grid.querySelectorAll(".swap-picture-number").forEach((badge, index) => {
        badge.textContent = `<Picture ${index + count + 2}>`;
      });
      $("swap-identity-picture-hint").textContent = count > 1
        ? `<Picture 2>–<Picture ${count + 1}> are reserved for the selected character.`
        : "<Picture 2> is reserved for the selected character.";
    },
    isBusy: () => !loaded || opening,
    prepare: () => Promise.all(photos.map(({ blob }) => uploadCharacterPng(blob, "character-swap"))),
  };
}

export function createSwapProfiles({ api, isActive, onSelect, onStatus }) {
  const picker = $("swap-picker-dialog"), editor = $("swap-profile-dialog"), deletion = $("swap-delete-dialog");
  const identityGrid = $("swap-identity-grid");
  const identityDrop = $("swap-identity-drop"), identityPick = $("swap-identity-pick");
  const identityModes = [...editor.querySelectorAll('[name="swap-identity-mode"]')];
  const input = $("swap-profile-files"), nameInput = $("swap-profile-name-input"), save = $("swap-profile-save");
  const preset = $("swap-preset");
  let settings, profiles = [], photos = [], editingId = "", editingRevision, libraryError = "", opening = false, pending;
  let request = 0, editingParent, editingPresets;
  const owner = (id) => profiles.find(profile => profile.id === id || profile.presets?.some(item => item.id === id));
  const find = (id) => {
    const character = owner(id);
    return character?.id === id ? character : character?.presets?.find(item => item.id === id);
  };
  const selected = () => find(settings?.characterProfileId);
  const avatar = (profile) => profile.cover || profile.images[0].url;
  const coverEditor = createCoverEditor({
    prefix: "swap-cover", onChange: renderEditor, onError: (message) => notice("swap-cover-error", message),
  });
  const busy = () => opening || pending || coverEditor.isLoading();
  const countText = (profile) => `${profile.images.length} identity photos · ${profile.identityMode === "individual" ? "Individual" : "Mosaic"}`;
  const editorMode = () => identityModes.find(({ checked }) => checked)?.value ?? "mosaic";

  function renderSummary() {
    const profile = selected();
    const character = owner(profile?.id);
    const isPreset = profile !== character;
    const photo = isPreset ? avatar(profile) : profile?.cover;
    const cover = $("swap-profile-cover");
    cover.hidden = !photo;
    if (photo) cover.src = photo;
    else cover.removeAttribute("src");
    $("swap-profile-placeholder").hidden = !!photo;
    $("swap-profile-name").textContent = character?.name || "No character selected";
    $("swap-profile-detail").textContent = profile ? (settings.mode === "swap" ? "First identity photo" : countText(profile))
      : settings?.mode === "ref2va" ? "Optional · H3 identity photos"
      : profiles.length ? "Choose a saved character" : "Create a character with identity photos";
    $("swap-profile-edit").hidden = !profile;
    $("swap-profile-edit").title = character?.presets ? "Edit character and original photos" : "View identity photos or edit character";
    $("swap-preset-row").hidden = !character;
    $("swap-preset-edit").hidden = !isPreset;
    preset.replaceChildren();
    if (character) {
      preset.add(new Option("Original", character.id));
      for (const item of character.presets ?? []) preset.add(new Option(item.name, item.id));
      preset.value = profile.id;
      preset.disabled = !character.presets?.length;
      preset.title = preset.selectedOptions[0].text;
    }
    $("video-character-tools").hidden = settings?.mode !== "ref2va" || !settings.characterProfileId;
    notice("swap-library-status", libraryError);
    const individual = profile?.identityMode === "individual";
    $("video-character-frame").hidden = settings?.mode !== "ref2va" || !individual;
    onStatus(individual ? profile.images.length : profile ? 1 : 0, individual ? profile.images[0] : null);
  }

  function select(profile, workspaceSettings = settings) {
    workspaceSettings.characterProfileId = profile?.id || "";
    renderSummary();
    onSelect(workspaceSettings);
  }

  function renderPicker() {
    const active = owner(settings.characterProfileId);
    const cards = profiles.map((profile) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "character-picker-card";
      card.setAttribute("aria-pressed", String(profile === active));
      const caption = document.createElement("span");
      caption.className = "character-picker-label";
      const title = document.createElement("strong"), count = document.createElement("small");
      title.textContent = profile.name; count.textContent = profile.presets ? (profile.presets.length + 1) + " presets" : countText(profile);
      caption.append(title, count);
      const cover = profile.cover ? thumbnail(profile.cover) : document.createElement("span");
      if (profile.cover) cover.loading = "lazy";
      else {
        cover.className = "character-picker-placeholder";
        cover.setAttribute("aria-hidden", "true");
        cover.textContent = Array.from(profile.name)[0].toLocaleUpperCase();
      }
      card.append(cover, caption);
      card.addEventListener("click", () => { select(profile === active ? selected() : profile); picker.close(); });
      return card;
    });
    $("swap-picker-grid").replaceChildren(...cards);
    $("swap-picker-empty").hidden = !!cards.length || !!libraryError;
    notice("swap-picker-error", libraryError);
  }

  function renderEditor() {
    const tiles = photos.map((photo, index) => photoTile(photo, `Identity photo ${index + 1}`, () => {
      if (photo.blob) URL.revokeObjectURL(photo.url);
      photos.splice(index, 1);
      notice("swap-profile-error");
      renderEditor();
      const buttons = identityGrid.querySelectorAll(".swap-photo-remove");
      (buttons[index] || buttons[index - 1] || identityPick).focus();
    }, busy()));
    const first = settings?.mode === "ref2va" ? 1 : 2;
    if (editorMode() === "individual") tiles.forEach((tile, index) => tile.append(pictureBadge(index + first)));
    identityGrid.replaceChildren(...tiles);
    identityGrid.hidden = !tiles.length;
    identityPick.hidden = photos.length >= maxIdentityPhotos;
    identityPick.disabled = busy();
    identityDrop.setAttribute("aria-busy", String(opening));
    identityPick.querySelector("strong").textContent = opening ? "Opening photos…" : "Choose or drop photos";
    const remaining = maxIdentityPhotos - photos.length;
    identityPick.querySelector("small").textContent = photos.length
      ? `${remaining} ${remaining === 1 ? "space" : "spaces"} left` : "Up to six at once";
    $("swap-photos-count").textContent = `${photos.length} / ${maxIdentityPhotos}`;
    save.disabled = busy() || photos.length < 2 || !nameInput.value.trim();
    $("swap-profile-delete").disabled = busy();
    $("swap-delete-confirm").disabled = !!pending;
    nameInput.disabled = !!pending;
    for (const option of identityModes) option.disabled = !!pending;
    coverEditor.setDisabled(!!(opening || pending));
    for (const dialog of [editor, deletion]) {
      for (const control of dialog.querySelectorAll("[data-close]")) control.disabled = !!pending;
    }
  }

  function openEditor(profile, parent) {
    if (!isActive() || busy() || !settings) return;
    photos = [...(profile?.images || [])];
    editingId = profile?.id || "";
    editingRevision = profile?.revision;
    editingParent = parent;
    editingPresets = profile?.presets?.map(item => item.revision);
    const mode = profile?.identityMode ?? (parent && selected()?.identityMode) ?? "mosaic";
    for (const option of identityModes) option.checked = option.value === mode;
    nameInput.value = profile?.name || "";
    const action = profile ? "Edit" : "Create";
    $("swap-profile-title").textContent = parent ? `${action} preset · ${parent.name}`
      : editingPresets ? "Edit character · Original" : `${action} character`;
    $("swap-profile-name-label").textContent = parent ? "Preset name" : "Name";
    save.textContent = profile ? "Save changes" : parent ? "Create preset" : "Create character";
    $("swap-profile-delete").hidden = !profile;
    notice("swap-profile-error");
    notice("swap-cover-error");
    coverEditor.open(profile);
    if (picker.open) picker.close();
    editor.showModal();
    nameInput.focus();
  }

  async function addPhotos(files) {
    if (busy() || !editor.open) return;
    const available = maxIdentityPhotos - photos.length;
    if (!available) { notice("swap-profile-error", "The six slots are full. Remove a photo to add another."); return; }
    const batch = files.filter(({ size }) => size > 0);
    if (!batch.length) { notice("swap-profile-error", "Choose individual image files."); return; }
    opening = true; notice("swap-profile-error"); renderEditor();
    let failed = 0, skipped = 0, firstError;
    for (const [index, file] of batch.entries()) {
      if (!editor.open) break;
      if (photos.length >= maxIdentityPhotos) { skipped = batch.length - index; break; }
      try {
        const blob = await preparePhoto(file);
        if (editor.open) photos.push({ blob, url: URL.createObjectURL(blob) });
      } catch (failure) {
        failed++;
        firstError ||= failure.message;
      }
    }
    const errors = [];
    if (skipped) errors.push(`${skipped} extra ${skipped === 1 ? "photo was" : "photos were"} skipped. The limit is six.`);
    if (failed) errors.push(failed === 1 ? firstError : `${failed} photos could not be opened.`);
    if (editor.open) notice("swap-profile-error", errors.join(" "));
    opening = false; renderEditor();
  }

  identityPick.addEventListener("click", () => input.click());
  for (const option of identityModes) option.addEventListener("change", renderEditor);
  attachFiles(input, identityDrop, addPhotos);
  editor.addEventListener("paste", (event) => {
    const files = [...event.clipboardData.files].filter(isImageFile);
    if (files.length) { event.preventDefault(); void addPhotos(files); }
  });
  nameInput.addEventListener("input", () => { save.disabled = busy() || photos.length < 2 || !nameInput.value.trim(); });
  $("swap-profile-pick").addEventListener("click", () => {
    if (isActive() && settings) { renderPicker(); picker.showModal(); }
  });
  for (const id of ["swap-profile-create", "swap-picker-create"]) $(id).addEventListener("click", () => openEditor());
  $("swap-profile-edit").addEventListener("click", () => openEditor(owner(settings.characterProfileId)));
  preset.addEventListener("change", () => select(find(preset.value)));
  $("swap-preset-create").addEventListener("click", () => openEditor(null, owner(settings.characterProfileId)));
  $("swap-preset-edit").addEventListener("click", () => openEditor(selected(), owner(settings.characterProfileId)));
  $("video-character-remove").addEventListener("click", () => {
    select(null);
    $("swap-profile-pick").focus();
  });
  for (const dialog of [picker, editor, deletion]) {
    let pressedOutside = false;
    const onBackdrop = (event) => {
      if (event.target !== dialog) return false;
      const { left, top, right, bottom } = dialog.getBoundingClientRect();
      return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
    };
    dialog.addEventListener("pointerdown", (event) => { pressedOutside = event.button === 0 && onBackdrop(event); });
    dialog.addEventListener("click", (event) => {
      if (!busy() && pressedOutside && onBackdrop(event)) dialog.close();
      pressedOutside = false;
    });
    dialog.addEventListener("cancel", (event) => { if (pending) event.preventDefault(); });
  }
  editor.addEventListener("close", () => {
    if (editor.open) return;
    for (const photo of photos) if (photo.blob) URL.revokeObjectURL(photo.url);
    photos = [];
    coverEditor.close();
  });

  async function mutate(errorId, makeRequest, onSuccess) {
    if (busy()) return;
    pending = Promise.resolve().then(makeRequest).then((data) => api(endpoint, data));
    request++; notice(errorId); renderEditor();
    try {
      ({ profiles } = await pending);
      libraryError = "";
      onSuccess();
      renderSummary();
      if (isActive()) $("swap-profile-pick").focus();
    } catch (failure) {
      notice(errorId, failure.message);
      if (failure.status === 409) {
        try {
          ({ profiles } = await api(endpoint));
          renderSummary();
        } catch { /* Keep the original error visible. */ }
      }
    }
    finally { pending = null; renderEditor(); }
  }

  $("swap-profile-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const name = nameInput.value.trim(), id = editingId, revision = editingRevision, workspaceSettings = settings;
    if (!name || photos.length < 2) return;
    const identityMode = editorMode();
    const parentId = editingParent?.id;
    void mutate("swap-profile-error", async () => ({
      action: id ? "edit" : "create", id, revision, ...(!id && parentId && { parentId }), profile: {
        name, identityMode, ...coverEditor.fields(),
        images: await Promise.all(photos.map(async (photo) => photo.id ? { id: photo.id } : { data: await readDataUrl(photo.blob) })),
      },
    }), () => {
      const items = parentId ? owner(parentId).presets : profiles;
      const saved = items.find((item) => id ? item.id === id : item.name === name);
      if (id && !parentId && owner(workspaceSettings.characterProfileId) === saved) {
        select(find(workspaceSettings.characterProfileId), workspaceSettings);
      } else select(saved, workspaceSettings);
      if (editor.open) editor.close();
    });
  });
  $("swap-profile-delete").addEventListener("click", () => {
    const item = find(editingId);
    if (!item) return;
    $("swap-delete-title").textContent = $("swap-delete-confirm").textContent = editingParent ? "Delete preset" : "Delete character";
    $("swap-delete-description").textContent = editingParent ? "Remove only this preset and its identity photos. Keep the character and its other presets."
      : item.presets?.length ? "Remove this character, all its presets and their identity photos from the Swap library."
      : "Remove this character and its identity photos from the Swap library.";
    $("swap-delete-name").textContent = editingParent ? editingParent.name + " · " + item.name : item.name;
    notice("swap-delete-error");
    deletion.showModal();
  });
  $("swap-delete-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const id = editingId, revision = editingRevision, workspaceSettings = settings;
    void mutate("swap-delete-error", () => ({ action: "delete", id, revision, presetRevisions: editingPresets }), () => {
      select(editingParent && find(editingParent.id), workspaceSettings);
      if (deletion.open) deletion.close();
      if (editor.open) editor.close();
    });
  });

  return {
    async load(workspaceSettings) {
      settings = workspaceSettings;
      const version = ++request;
      $("swap-character").inert = true;
      if (settings.mode === "ref2va") {
        profiles = [];
        libraryError = "";
        renderSummary();
      }
      try {
        if (pending) await pending.catch(() => {});
        const { profiles: saved } = await api(endpoint);
        if (version !== request) return;
        profiles = saved; libraryError = "";
        if (settings.characterProfileId && !selected()) { select(null); return; }
      } catch (failure) {
        if (version !== request) return;
        libraryError = failure.message;
      } finally {
        if (version === request) $("swap-character").inert = false;
      }
      renderSummary();
    },
    ready: () => !$("swap-character").inert && Boolean(selected()) && !libraryError,
    choices: () => profiles.flatMap(character => [
      { id: character.id, name: character.name },
      ...(character.presets ?? []).map(item => ({ id: item.id, name: character.name + " · " + item.name })),
    ]),
    identity() {
      const profile = selected();
      return { identityMode: profile?.identityMode ?? "mosaic", identityPhotoIds: profile?.images.map(({ id }) => id) || [] };
    },
    close() {
      request++;
      settings = undefined;
      for (const dialog of [deletion, editor, picker]) if (dialog.open) dialog.close();
    },
  };
}
