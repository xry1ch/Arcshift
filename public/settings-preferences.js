const themes = [
  ["midnight", "Midnight"], ["light", "Light"], ["retrowave", "Retrowave"],
];
const models = [
  ["krea2", "Krea 2"], ["klein", "Klein 9B"], ["h3-image", "MiniMax H3 Image"], ["qwen-image-2.1", "Qwen Image 2.1"], ["h3-video", "MiniMax H3 Video"],
];
const workspaces = [
  ["generation", "Image Generation"], ["edit", "Image Edit"], ["i2i", "Image 2 Image"],
  ["character", "Character"], ["video", "Video Generation"], ["post", "Post Processing"],
];
const roots = [["input", "Input"], ["output", "Output"]];

export function createSettingsPreferences({ generalPanel, appearancePanel, loraPanel, storagePanel, api, onChange, previewTheme }) {
  appearancePanel.innerHTML = `
    <h3 class="app-settings-section-title">Appearance</h3>
    <p class="app-settings-help">Choose a theme for Arcshift.</p>
    <fieldset class="app-settings-theme-grid">
      <legend class="sr-only">Workspace theme</legend>
      ${themes.map(([id, name]) => `<label class="setup-theme-option" data-theme-option="${id}">
        <span class="setup-theme-sample" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
        <span class="setup-theme-label"><input type="radio" name="app-settings-theme" value="${id}">${name}</span>
      </label>`).join("")}
    </fieldset>`;

  loraPanel.innerHTML = `
    <h3 class="app-settings-section-title">LoRA folders</h3>
    <p class="app-settings-help">Choose how names appear in the library and which folders each model can use.</p>
    <label class="app-settings-option">
      <svg class="heading-icon" aria-hidden="true"><use href="#heading-text"/></svg>
      <span class="app-settings-option-label">
        <strong id="app-settings-lora-names-label">Normalize LoRA names</strong>
        <span id="app-settings-lora-names-description">Show cinematic_light as Cinematic Light. Search works with either name.</span>
      </span>
      <span class="switch"><input id="app-settings-lora-names" type="checkbox" role="switch" aria-labelledby="app-settings-lora-names-label" aria-describedby="app-settings-lora-names-description" checked><span aria-hidden="true"></span></span>
    </label>
    <label class="app-settings-option">
      <svg class="heading-icon" aria-hidden="true"><use href="#heading-image"/></svg>
      <span class="app-settings-option-label">
        <strong id="app-settings-civitai-label">Auto-fill LoRA details from Civitai</strong>
        <span id="app-settings-civitai-description">On restart, fill missing covers, links and trigger words across all LoRA folders. Only SHA-256 hashes are sent to Civitai. Files stay local.</span>
        <span id="app-settings-civitai-status" role="status" hidden></span>
      </span>
      <span class="switch"><input id="app-settings-civitai" type="checkbox" role="switch" aria-labelledby="app-settings-civitai-label" aria-describedby="app-settings-civitai-description"><span aria-hidden="true"></span></span>
    </label>
    <label class="setup-lora-mode app-settings-option">
      <svg class="heading-icon" aria-hidden="true"><use href="#heading-folder"/></svg>
      <span class="setup-lora-mode-label"><strong id="app-settings-lora-label">Search all LoRA folders</strong><code>models/loras</code></span>
      <span class="switch"><input id="app-settings-lora-global" type="checkbox" role="switch" aria-labelledby="app-settings-lora-label" aria-controls="app-settings-lora-custom" checked><span aria-hidden="true"></span></span>
    </label>
    <div class="app-settings-lora-custom" id="app-settings-lora-custom" hidden>
      <p class="app-settings-help">Choose a folder to include its subfolders. A blank field uses all folders for that model.</p>
      <div class="setup-lora-fields">
        ${models.map(([id, name]) => `<label>${name}
          <input type="text" data-app-settings-lora="${id}" list="app-settings-lora-suggestions" placeholder="All folders" maxlength="512" spellcheck="false" autocomplete="off">
        </label>`).join("")}
      </div>
      <datalist id="app-settings-lora-suggestions"></datalist>
      <p class="app-settings-help" id="app-settings-lora-status" role="status" hidden></p>
    </div>`;

  storagePanel.innerHTML = `
    <h3 class="app-settings-section-title">Inputs &amp; outputs</h3>
    <p class="app-settings-help">Use ComfyUI’s folders or set a destination and filename prefix for each workspace.</p>
    <div class="app-settings-storage">
      <div class="setup-storage-roots" role="group" aria-label="ComfyUI folders">
        ${roots.map(([type, name]) => `<div class="setup-storage-root">
          <svg class="heading-icon" aria-hidden="true"><use href="#heading-folder"/></svg>
          <div><strong>${name}</strong><code data-app-settings-storage-path="${type}">Managed by ComfyUI</code></div>
          <button class="text-button app-settings-open-folder" data-app-settings-storage-open="${type}" type="button" aria-label="Open ${type} folder" disabled>Open</button>
        </div>`).join("")}
      </div>
      <p class="app-settings-help" id="app-settings-storage-status" role="status" hidden></p>
      <div class="app-settings-storage-workflow">
        <label>Workspace
          <select id="app-settings-storage-workspace">
            ${workspaces.map(([id, name]) => `<option value="${id}">${name}</option>`).join("")}
          </select>
        </label>
        <div class="app-settings-path-controls" role="group" aria-label="Workspace storage">
          <label id="app-settings-input-field">Input folder<input data-app-settings-storage="inputFolder" type="text" list="app-settings-input-suggestions" placeholder="ComfyUI default" maxlength="512" spellcheck="false" autocomplete="off"></label>
          <label>Output folder<input id="app-settings-output-folder" data-app-settings-storage="outputFolder" type="text" list="app-settings-output-suggestions" placeholder="ComfyUI default" maxlength="512" spellcheck="false" autocomplete="off"></label>
          <label>Filename prefix<input id="app-settings-output-prefix" data-app-settings-storage="prefix" type="text" placeholder="Workflow default" maxlength="100" spellcheck="false" autocomplete="off"></label>
        </div>
        <div class="setup-storage-example">
          <span>Example</span><output id="app-settings-storage-example" for="app-settings-output-folder app-settings-output-prefix"></output>
        </div>
      </div>
      <div class="setup-storage-gallery">
        <h4><svg class="heading-icon" aria-hidden="true"><use href="#heading-grid"/></svg>Image 2 Image gallery</h4>
        <label>Library folder<input id="app-settings-gallery-folder" type="text" list="app-settings-input-suggestions" placeholder="Optional" maxlength="512" spellcheck="false" autocomplete="off" aria-describedby="app-settings-gallery-help"></label>
        <p class="app-settings-help" id="app-settings-gallery-help">Choose an existing folder under Input. Pasted images are saved in the gallery subfolder you’re viewing.</p>
      </div>
      <datalist id="app-settings-input-suggestions"></datalist>
      <datalist id="app-settings-output-suggestions"></datalist>
    </div>`;

  const rememberInputsSwitch = generalPanel.querySelector("#app-settings-remember-inputs");
  const saveOutputMetadataSwitch = generalPanel.querySelector("#app-settings-save-output-metadata");
  const startupWorkspaceSelect = generalPanel.querySelector("#app-settings-startup-workspace");
  const generateShortcutSwitch = generalPanel.querySelector("#app-settings-generate-shortcut");
  const simplifyQueueSwitch = generalPanel.querySelector("#app-settings-simplify-queue");
  const themeInputs = [...appearancePanel.querySelectorAll('input[type="radio"]')];
  const selectedTheme = () => themeInputs.find((input) => input.checked)?.value || "midnight";
  const loraGlobal = loraPanel.querySelector("#app-settings-lora-global");
  const loraNames = loraPanel.querySelector("#app-settings-lora-names");
  const civitai = loraPanel.querySelector("#app-settings-civitai");
  const loraCustom = loraPanel.querySelector("#app-settings-lora-custom");
  const loraSuggestions = loraPanel.querySelector("#app-settings-lora-suggestions");
  const loraStatus = loraPanel.querySelector("#app-settings-lora-status");
  const loraFields = [...loraPanel.querySelectorAll("[data-app-settings-lora]")];
  const workspace = storagePanel.querySelector("#app-settings-storage-workspace");
  const storageFields = [...storagePanel.querySelectorAll("[data-app-settings-storage]")];
  const inputField = storagePanel.querySelector("#app-settings-input-field");
  const gallery = storagePanel.querySelector("#app-settings-gallery-folder");
  const fileExample = storagePanel.querySelector("#app-settings-storage-example");
  const storageStatus = storagePanel.querySelector("#app-settings-storage-status");
  const rootButtons = [...storagePanel.querySelectorAll("[data-app-settings-storage-open]")];
  let tabs = {}, version = 0, loadingFolders = false;

  async function loadLoRAs() {
    if (loadingFolders) return;
    loadingFolders = true;
    loraStatus.hidden = true;
    try {
      const { folders } = await api("/api/setup/lora-folders", undefined, 6000);
      const parents = new Map();
      for (const folder of folders) {
        const parent = folder.split(/[\\/]/, 1)[0];
        if (parent && !parents.has(parent.toLowerCase())) parents.set(parent.toLowerCase(), parent);
      }
      loraSuggestions.replaceChildren(...Array.from(parents.values(), (parent) => new Option(parent + "/", parent + "/")));
    } catch {
      loraStatus.textContent = "Folder suggestions are unavailable. You can enter a path.";
      loraStatus.hidden = false;
    } finally { loadingFolders = false; }
  }

  function showFileExample() {
    const id = workspace.value;
    const { outputFolder, prefix } = tabs[id] || {};
    const folder = outputFolder?.replaceAll("\\", "/").replace(/\/+$/, "");
    const basename = prefix || { video: "VideoGeneration", post: "PostProcessing" }[id] || "Image";
    fileExample.value = ["output", folder, `${basename}_00001.${id === "video" ? "mp4" : "png"}`].filter(Boolean).join("/");
  }

  function showWorkspace() {
    inputField.hidden = workspace.value === "generation";
    for (const field of storageFields) field.value = tabs[workspace.value]?.[field.dataset.appSettingsStorage] ?? "";
    showFileExample();
  }

  generalPanel.addEventListener("change", onChange);
  appearancePanel.addEventListener("change", () => {
    previewTheme(selectedTheme());
    onChange();
  });
  loraNames.addEventListener("change", onChange);
  civitai.addEventListener("change", onChange);
  loraGlobal.addEventListener("change", () => {
    loraCustom.hidden = loraGlobal.checked;
    if (!loraCustom.hidden) void loadLoRAs();
    onChange();
  });
  for (const field of loraFields) field.addEventListener("input", onChange);
  workspace.addEventListener("change", showWorkspace);
  gallery.addEventListener("input", onChange);
  for (const field of storageFields) field.addEventListener("input", () => {
    const values = storageFields
      .filter((input) => !input.closest("label").hidden && input.value.trim())
      .map((input) => [input.dataset.appSettingsStorage, input.value.trim()]);
    if (values.length) tabs[workspace.value] = Object.fromEntries(values);
    else delete tabs[workspace.value];
    showFileExample();
    onChange();
  });
  for (const button of rootButtons) button.addEventListener("click", async () => {
    const request = version;
    button.disabled = true;
    storageStatus.hidden = true;
    try {
      const { simulated } = await api("/api/setup/storage/open-folder", { type: button.dataset.appSettingsStorageOpen });
      if (request === version && simulated) {
        storageStatus.textContent = "Folder opening is simulated in this preview.";
        storageStatus.hidden = false;
      }
    } catch (error) {
      if (request !== version) return;
      storageStatus.textContent = error.message;
      storageStatus.hidden = false;
    } finally {
      if (request === version) button.disabled = false;
    }
  });

  function show({ theme, rememberInputs, saveOutputMetadata, startupWorkspace, generateShortcut, simplifyQueue, normalizeLoraNames, autoFillLoras, loraFolders, storage, input, output, inputFolders = [], outputFolders = [], galleryDefault }) {
    version++;
    rememberInputsSwitch.checked = rememberInputs !== false;
    saveOutputMetadataSwitch.checked = saveOutputMetadata !== false;
    startupWorkspaceSelect.value = startupWorkspace === "last" ? "last" : "generation";
    generateShortcutSwitch.checked = generateShortcut !== false;
    simplifyQueueSwitch.checked = simplifyQueue === true;
    const themeInput = themeInputs.find((option) => option.value === theme) || themeInputs[0];
    themeInput.checked = true;
    loraGlobal.checked = loraFolders?.global !== false;
    loraNames.checked = normalizeLoraNames !== false;
    civitai.checked = autoFillLoras === true;
    loraCustom.hidden = loraGlobal.checked;
    for (const field of loraFields) {
      const folder = loraFolders?.folders?.[field.dataset.appSettingsLora];
      field.value = folder ? folder.replaceAll("\\", "/").replace(/\/+(?:\*)?$/, "") + "/" : "";
    }
    if (!loraCustom.hidden) void loadLoRAs();
    const paths = { input, output };
    const suggestions = { input: inputFolders, output: outputFolders };
    for (const button of rootButtons) {
      const type = button.dataset.appSettingsStorageOpen;
      const label = storagePanel.querySelector(`[data-app-settings-storage-path="${type}"]`);
      label.textContent = paths[type] || "Managed by ComfyUI";
      label.title = paths[type] || "";
      button.disabled = !paths[type];
      storagePanel.querySelector(`#app-settings-${type}-suggestions`).replaceChildren(
        ...suggestions[type].map((folder) => new Option(folder, folder)),
      );
    }
    storageStatus.hidden = true;
    tabs = { ...storage?.tabs };
    gallery.value = storage?.galleryFolder || "";
    gallery.placeholder = galleryDefault ? `${galleryDefault} (current library)` : "Optional";
    showWorkspace();
  }

  function collect() {
    const folders = Object.fromEntries(loraFields
      .filter((field) => field.value.trim())
      .map((field) => [field.dataset.appSettingsLora, field.value.trim()]));
    return {
      rememberInputs: rememberInputsSwitch.checked,
      saveOutputMetadata: saveOutputMetadataSwitch.checked,
      startupWorkspace: startupWorkspaceSelect.value,
      generateShortcut: generateShortcutSwitch.checked,
      simplifyQueue: simplifyQueueSwitch.checked,
      normalizeLoraNames: loraNames.checked,
      autoFillLoras: civitai.checked,
      theme: selectedTheme(),
      loraFolders: { global: loraGlobal.checked, folders },
      storage: { tabs: { ...tabs }, galleryFolder: gallery.value.trim() },
    };
  }

  return { show, collect };
}
