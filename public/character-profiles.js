import { encodeCover, prepareCover } from "./image-input.js";
import { loraTitle, pickLora } from "./lora-picker.js";

const endpoint = "/api/character/profiles";
const maxTraits = 24;
const normalized = (name) => name.replaceAll("\\", "/").toLowerCase();
const centerCrop = () => ({ x: 0.5, y: 0.5, zoom: 1 });
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function createCoverEditor({ prefix = "character-profile-cover", onChange, onError }) {
  const $ = (id) => document.getElementById(`${prefix}-${id}`);
  const fileInput = $("file");
  const preview = $("preview");
  const zoom = $("zoom");
  const context = preview.getContext("2d");
  let initial, source, image, drag;
  let crop = centerCrop(), dirty = false, loading = false, disabled = false, version = 0;

  const cropSide = () => Math.min(image.width, image.height) / crop.zoom;

  function draw() {
    const side = cropSide();
    const x = clamp(crop.x * image.width - side / 2, 0, image.width - side);
    const y = clamp(crop.y * image.height - side / 2, 0, image.height - side);
    crop.x = (x + side / 2) / image.width;
    crop.y = (y + side / 2) / image.height;
    zoom.value = crop.zoom;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, x, y, side, side, 0, 0, preview.width, preview.height);
  }

  function stopDrag() {
    drag = null;
    preview.removeAttribute("data-dragging");
  }

  async function load(read, newCover = false) {
    const request = ++version;
    loading = true;
    onChange();
    try {
      const uri = await read();
      const next = new Image();
      next.src = uri;
      await next.decode();
      if (request !== version) return;
      source = uri;
      image = next;
      if (newCover) { crop = centerCrop(); dirty = true; }
      draw();
    } catch (failure) {
      if (request === version) onError(failure.message || "Could not open this cover.");
    } finally {
      if (request === version) { loading = false; onChange(); }
    }
  }

  for (const id of ["pick", "replace"]) $(id).addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const [file] = fileInput.files;
    fileInput.value = "";
    if (!file || disabled || loading) return;
    onError("");
    void load(() => prepareCover(file), true);
  });
  $("remove").addEventListener("click", () => {
    initial = { cover: null };
    image = source = null;
    dirty = false;
    onChange();
    $("pick").focus();
  });
  $("reset").addEventListener("click", () => { crop = centerCrop(); dirty = true; draw(); });
  zoom.addEventListener("input", () => { crop.zoom = zoom.valueAsNumber; dirty = true; draw(); });

  function pan(dx, dy) {
    const offset = cropSide() / preview.getBoundingClientRect().width;
    crop.x -= dx * offset / image.width;
    crop.y -= dy * offset / image.height;
    dirty = true;
    draw();
  }

  preview.addEventListener("pointerdown", (event) => {
    if (!image || disabled || loading || drag || event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    preview.setPointerCapture(event.pointerId);
    preview.setAttribute("data-dragging", "");
    preview.focus({ preventScroll: true });
  });
  preview.addEventListener("pointermove", (event) => {
    if (event.pointerId !== drag?.id || disabled || loading) return;
    pan(event.clientX - drag.x, event.clientY - drag.y);
    Object.assign(drag, { x: event.clientX, y: event.clientY });
  });
  preview.addEventListener("lostpointercapture", stopDrag);
  preview.addEventListener("keydown", (event) => {
    if (!image || disabled || loading) return;
    const step = event.shiftKey ? 24 : 8;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!move) return;
    event.preventDefault();
    pan(...move);
  });

  return {
    open(profile) {
      version++;
      stopDrag();
      fileInput.value = "";
      initial = { cover: profile?.cover ?? null, coverSource: profile?.coverSource, coverCrop: profile?.coverCrop };
      source = image = null;
      crop = initial.coverCrop ? { ...initial.coverCrop } : centerCrop();
      dirty = loading = false;
      const uri = initial.coverSource || initial.cover;
      if (uri) void load(() => uri);
      else onChange();
    },
    isLoading: () => loading,
    setDisabled(locked) {
      disabled = locked;
      preview.hidden = !image;
      preview.tabIndex = locked || loading ? -1 : 0;
      $("controls").hidden = !image;
      $("pick").hidden = !!image;
      for (const control of [$("pick"), $("replace"), $("remove"), $("reset"), zoom]) control.disabled = locked || loading;
    },
    fields() {
      if (!dirty) return initial;
      return { cover: encodeCover(preview, 48), coverSource: source, coverCrop: { ...crop } };
    },
    close() {
      version++;
      stopDrag();
      source = image = null;
      loading = false;
    },
  };
}

export function createCharacterProfiles({ api, isActive, onSelect, syncSelectionIndicator }) {
  const $ = (id) => document.getElementById(id);
  const picker = $("character-picker-dialog");
  const editor = $("character-profile-dialog");
  const deletion = $("character-profile-delete-dialog");
  const editorForm = $("character-profile-form");
  const editorTabs = $("character-editor-tabs");
  const tabs = [...editorTabs.querySelectorAll("[data-character-editor-tab]")];
  const tabPanels = [...editor.querySelectorAll("[data-character-editor-panel]")];
  const traitInput = $("character-trait-input");
  const addTraitButton = $("character-trait-add");
  const traitList = $("character-traits-list");
  const nameInput = $("character-profile-name-input");
  const loraInput = $("character-profile-lora");
  const triggerWord = $("character-trigger-word");
  const slider = $("character-profile-weight");
  const weightInput = $("character-profile-weight-value");
  const saveButton = $("character-profile-save");
  const deleteButton = $("character-profile-delete");
  let settings, profiles = [], loras = [], loraChoices = [], libraryError = "";
  let editingId = "", traits = [], pending, loadRequest = 0;
  const coverEditor = createCoverEditor({ onChange: updateEditor, onError: (message) => showError("character-profile-error", message) });

  const selected = () => profiles.find(({ id }) => id === settings?.characterProfileId);
  const availableLora = (name) => loras.find((lora) => normalized(lora) === normalized(name));

  function showError(id, message = "") {
    const notice = $(id);
    notice.textContent = message;
    notice.hidden = !message;
  }

  function selectEditorTab(name) {
    for (const tab of tabs) {
      const active = tab.dataset.characterEditorTab === name;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of tabPanels) panel.hidden = panel.dataset.characterEditorPanel !== name;
    syncSelectionIndicator(editorTabs);
  }

  function syncTraitInput() {
    traitInput.disabled = !!pending;
    addTraitButton.disabled = !!pending || !traitInput.value.trim();
  }

  function renderTraits() {
    const chips = traits.map((trait, index) => {
      const chip = document.createElement("li");
      chip.className = "character-trait-chip";
      const text = document.createElement("span");
      text.textContent = trait;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.setAttribute("aria-label", `Remove ${trait}`);
      remove.addEventListener("click", () => {
        if (pending) return;
        traits.splice(index, 1);
        renderTraits();
        showError("character-traits-status", `Removed ${trait}.`);
        const buttons = traitList.querySelectorAll("button");
        (buttons[index] || buttons[index - 1] || traitInput).focus();
      });
      chip.append(text, remove);
      return chip;
    });
    traitList.replaceChildren(...chips);
    $("character-traits-empty").hidden = !!chips.length;
    syncTraitInput();
  }

  function addTrait() {
    const trait = traitInput.value.trim();
    if (!trait) return true;
    if (traits.some((item) => item.toLowerCase() === trait.toLowerCase())) {
      traitInput.value = "";
      syncTraitInput();
      showError("character-traits-status", "This trait is already added.");
      return true;
    }
    if (traits.length >= maxTraits) {
      showError("character-traits-status", `Use up to ${maxTraits} traits.`);
      return false;
    }
    traits.push(trait);
    traitInput.value = "";
    renderTraits();
    showError("character-traits-status", "");
    return true;
  }

  function showCover(image, placeholder, uri) {
    image.hidden = !uri;
    placeholder.hidden = !!uri;
    if (uri) image.src = uri;
    else image.removeAttribute("src");
  }

  function renderSummary() {
    const profile = selected();
    $("character-profile-name").textContent = profile?.name || (settings?.characterProfileId ? "Character unavailable" : "No character selected");
    const detail = $("character-profile-detail");
    detail.textContent = profiles.length ? "Choose a character to generate" : "Create a character to generate";
    if (profile) {
      detail.textContent = availableLora(profile.lora) ? `${loraTitle(profile.lora)} · Weight ${profile.weight}` : "LoRA unavailable";
    }
    detail.title = profile?.lora || "";
    $("character-profile-edit").hidden = !profile;
    showCover($("character-profile-cover"), $("character-profile-placeholder"), profile?.cover);
  }

  function select(profile, workspaceSettings = settings) {
    workspaceSettings.characterProfileId = profile?.id || "";
    renderSummary();
    onSelect(workspaceSettings);
  }

  function renderPicker() {
    const grid = $("character-picker-grid");
    const cards = profiles.map((profile) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "character-picker-card";
      card.setAttribute("aria-pressed", String(profile.id === settings.characterProfileId));
      const portrait = document.createElement(profile.cover ? "img" : "span");
      if (profile.cover) {
        portrait.src = profile.cover;
        portrait.alt = "";
        portrait.loading = "lazy";
      } else {
        portrait.className = "character-picker-placeholder";
        portrait.textContent = profile.name.slice(0, 1).toLocaleUpperCase();
        portrait.setAttribute("aria-hidden", "true");
      }
      const label = document.createElement("span");
      label.className = "character-picker-label";
      const name = document.createElement("strong");
      name.textContent = profile.name;
      name.title = profile.name;
      const detail = document.createElement("small");
      detail.textContent = availableLora(profile.lora) ? `Weight ${profile.weight}` : "LoRA unavailable";
      label.append(name, detail);
      card.append(portrait, label);
      card.addEventListener("click", () => { select(profile); picker.close(); });
      return card;
    });
    grid.replaceChildren(...cards);
    $("character-picker-empty").hidden = !!cards.length || !!libraryError;
    showError("character-picker-error", libraryError);
  }

  function updateEditor() {
    const locked = !!pending || coverEditor.isLoading();
    saveButton.disabled = locked;
    deleteButton.disabled = locked;
    coverEditor.setDisabled(!!pending);
    syncTraitInput();
    for (const dialog of [editor, deletion]) {
      for (const button of dialog.querySelectorAll("[data-close]")) button.disabled = !!pending;
    }
    $("character-profile-delete-confirm").disabled = !!pending;
  }

  function setLora(name) {
    const available = availableLora(name);
    loraInput.value = available || name;
    loraInput.title = loraInput.value;
    loraInput.querySelector("span").textContent = !name ? "Select a LoRA" : (available ? "" : "Missing · ") + loraTitle(name);
  }

  function openEditor(profile) {
    if (!isActive() || !settings || pending) return;
    editingId = profile?.id || "";
    $("character-profile-title").textContent = profile ? "Edit character" : "Create character";
    saveButton.textContent = profile ? "Save changes" : "Create character";
    deleteButton.hidden = !profile;
    nameInput.value = profile?.name || "";
    setLora(profile?.lora || "");
    triggerWord.value = profile?.triggerWord || "";
    slider.value = weightInput.value = profile?.weight ?? 1;
    traits = [...(profile?.traits || [])];
    traitInput.value = "";
    renderTraits();
    showError("character-traits-status");
    selectEditorTab("profile");
    showError("character-profile-error");
    coverEditor.open(profile);
    if (picker.open) picker.close();
    editor.showModal();
    syncSelectionIndicator(editorTabs);
    nameInput.focus();
  }

  function mutate(payload) {
    loadRequest++;
    pending = api(endpoint, payload);
    updateEditor();
    return pending.then(({ profiles: updated }) => {
      profiles = updated;
      libraryError = "";
      renderSummary();
    }).finally(() => {
      pending = null;
      updateEditor();
    });
  }

  $("character-profile-pick").addEventListener("click", () => {
    if (!isActive() || !settings) return;
    renderPicker();
    picker.showModal();
  });
  for (const id of ["character-profile-create", "character-picker-create"]) $(id).addEventListener("click", () => openEditor());
  $("character-profile-edit").addEventListener("click", () => {
    const profile = selected();
    if (profile) openEditor(profile);
  });
  loraInput.onclick = () => pickLora(loraChoices, loraInput.value, setLora);
  slider.addEventListener("input", () => { weightInput.value = slider.value; });
  weightInput.addEventListener("input", () => { if (weightInput.validity.valid) slider.value = weightInput.value; });

  for (const tab of tabs) tab.addEventListener("click", () => selectEditorTab(tab.dataset.characterEditorTab));
  editorTabs.addEventListener("keydown", (event) => {
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    const targets = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    const next = tabs[targets[event.key]];
    selectEditorTab(next.dataset.characterEditorTab);
    next.focus();
  });
  traitInput.addEventListener("input", () => { syncTraitInput(); showError("character-traits-status"); });
  traitInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); addTrait(); }
  });
  addTraitButton.addEventListener("click", () => { addTrait(); traitInput.focus(); });

  for (const dialog of [picker, editor, deletion]) {
    let pressedOutside = false;
    const onBackdrop = (event) => {
      if (event.target !== dialog) return false;
      const { left, right, top, bottom } = dialog.getBoundingClientRect();
      return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
    };
    dialog.addEventListener("pointerdown", (event) => { pressedOutside = event.button === 0 && onBackdrop(event); });
    dialog.addEventListener("pointercancel", () => { pressedOutside = false; });
    dialog.addEventListener("click", (event) => {
      if (pressedOutside && !pending && onBackdrop(event)) dialog.close();
      pressedOutside = false;
    });
  }
  for (const dialog of [editor, deletion]) dialog.addEventListener("cancel", (event) => {
    if (pending) event.preventDefault();
  });
  editor.addEventListener("close", () => { if (!editor.open) coverEditor.close(); });

  editorForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending || coverEditor.isLoading() || !isActive()) return;
    const name = nameInput.value.trim();
    if (!name) { selectEditorTab("profile"); showError("character-profile-error", "Enter a character name."); nameInput.focus(); return; }
    if (!loraInput.value) { selectEditorTab("profile"); showError("character-profile-error", "Select a character LoRA."); loraInput.focus(); return; }
    if (!editorForm.checkValidity()) { selectEditorTab("profile"); editorForm.reportValidity(); return; }
    if (!addTrait()) { selectEditorTab("traits"); traitInput.focus(); return; }
    const id = editingId;
    const workspaceSettings = settings;
    showError("character-profile-error");
    try {
      await mutate({
        action: id ? "edit" : "create", id,
        profile: {
          name, lora: loraInput.value, triggerWord: triggerWord.value.trim(),
          weight: weightInput.valueAsNumber, traits, ...coverEditor.fields(),
        },
      });
      select(profiles.find((item) => id ? item.id === id : item.name === name), workspaceSettings);
      if (editor.open) editor.close();
      if (isActive()) $("character-profile-pick").focus();
    } catch (failure) {
      if (editor.open) showError("character-profile-error", failure.message);
    }
  });

  deleteButton.addEventListener("click", () => {
    const profile = profiles.find(({ id }) => id === editingId);
    if (!profile || pending) return;
    $("character-profile-delete-name").textContent = profile.name;
    showError("character-profile-delete-error");
    deletion.showModal();
  });
  $("character-profile-delete-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending || !isActive()) return;
    const id = editingId;
    const workspaceSettings = settings;
    showError("character-profile-delete-error");
    try {
      await mutate({ action: "delete", id });
      if (workspaceSettings.characterProfileId === id) select(null, workspaceSettings);
      if (deletion.open) deletion.close();
      if (editor.open) editor.close();
      if (isActive()) $("character-profile-pick").focus();
    } catch (failure) {
      if (deletion.open) showError("character-profile-delete-error", failure.message);
    }
  });

  return {
    async load(workspaceSettings, catalogLoras, choices = catalogLoras) {
      settings = workspaceSettings;
      loras = catalogLoras;
      loraChoices = choices;
      if (pending) await pending.catch(() => {});
      const version = ++loadRequest;
      try {
        const { profiles: saved } = await api(endpoint);
        if (version !== loadRequest) return;
        profiles = saved;
        libraryError = "";
        if (settings.characterProfileId && !selected()) { select(null); return; }
      } catch (failure) {
        if (version !== loadRequest) return;
        libraryError = failure.message;
      }
      renderSummary();
    },
    refreshLoras() {
      if (editor.open) setLora(loraInput.value);
      renderSummary();
    },
    ready() {
      const profile = selected();
      return !!profile && !!availableLora(profile.lora);
    },
    close() {
      for (const dialog of [deletion, editor, picker]) if (dialog.open) dialog.close();
    },
  };
}
