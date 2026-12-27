const themes = [
  ["midnight", "Midnight"], ["light", "Light"], ["retrowave", "Retrowave"],
];
const models = [
  ["krea2", "Krea 2"], ["klein", "Klein 9B"], ["h3-image", "MiniMax H3 Image"], ["qwen-image-2.1", "Qwen Image 2.1"], ["h3-video", "MiniMax H3 Video"],
];
const workspaces = [
  ["generation", "Image Generation"], ["edit", "Image Edit"], ["i2i", "Image 2 Image"],
  ["character", "Character"], ["video", "Video Generation"], ["video-edit", "Video Edit"], ["post", "Post Processing"],
];
const roots = [["input", "Input"], ["output", "Output"]];

function option(key, icon, label, description, choices) {
  const id = "app-settings-" + key.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
  const attrs = `id="${id}" data-preference="${key}" aria-labelledby="${id}-label" aria-describedby="${id}-description"`;
  return `<label class="app-settings-option">
    <svg class="heading-icon" aria-hidden="true"><use href="#heading-${icon}"/></svg>
    <span class="app-settings-option-label"><strong id="${id}-label">${label}</strong><span id="${id}-description">${description}</span></span>
    ${choices ? `<select ${attrs}>${choices.map(([value, name]) => `<option value="${value}">${name}</option>`).join("")}</select>`
      : `<span class="switch"><input ${attrs} type="checkbox" role="switch"><span aria-hidden="true"></span></span>`}
  </label>`;
}

export function createSettingsPreferences({ generalPanel, appearancePanel, queuePanel, memoryPanel, loraPanel, storagePanel, api, onChange, previewTheme }) {
  generalPanel.querySelector(".app-settings-section-title").insertAdjacentHTML("afterend", `
    ${option("startupWorkspace", "grid", "Startup workspace", "Choose which workspace opens when you launch Arcshift.", [...workspaces, ["last", "Last used"]])}
    ${option("rememberPrompts", "text", "Remember prompts", "Keep draft text and prompts in recent saves. Turning this off clears saved prompt text.")}
    ${option("rememberMedia", "image", "Remember media", "Restore attached images, masks and videos. Turning this off clears saved attachments from drafts.")}
    ${option("saveOutputMetadata", "input", "Save output metadata", "Embed prompts and workflow details in new output files.")}
    ${option("generateShortcut", "keyboard", "Generate shortcut", "Queue a job with Ctrl + Enter or ⌘ + Enter.")}`);

  appearancePanel.innerHTML = `
    <h3 class="app-settings-section-title">Appearance</h3>
    <fieldset class="app-settings-theme-grid">
      <legend class="sr-only">Workspace theme</legend>
      ${themes.map(([id, name]) => `<label class="setup-theme-option" data-theme-option="${id}">
        <span class="setup-theme-sample" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
        <span class="setup-theme-label"><input type="radio" name="app-settings-theme" value="${id}">${name}</span>
      </label>`).join("")}
    </fieldset>
    ${option("reduceAnimations", "performance", "Reduce animations", "Skip motion effects and transitions. When off, Arcshift follows your system setting.")}
    <h4 class="app-settings-subheading" id="app-settings-visible-label">Visible workspaces</h4>
    <p class="app-settings-help" id="app-settings-visible-help">Keep at least one tab visible. Direct links and Send to can still open hidden workspaces.</p>
    <fieldset class="app-settings-workspaces" aria-labelledby="app-settings-visible-label" aria-describedby="app-settings-visible-help">
      ${workspaces.map(([id, name]) => `<label><input type="checkbox" value="${id}">${name}</label>`).join("")}
    </fieldset>`;

  queuePanel.innerHTML = `
    <h3 class="app-settings-section-title">Queue &amp; notifications</h3>
    ${option("simplifyQueue", "queue", "Simplify queue", "Show only active jobs. Recent saves stay in your history.")}
    ${option("recentSavesLimit", "timing", "Recent saves limit", "Lowering the limit removes older entries from history. Output files stay in place.", [4, 8, 16, 32].map((n) => [n, n]))}
    ${option("soundEnabled", "sound", "Sound", "Play a chime when a result is ready for review or saved automatically.")}
    ${option("desktopNotifications", "bell", "Desktop notifications", "Get notified in the background when a result needs review, a job fails or the queue finishes.")}
    <p class="app-settings-help" id="app-settings-notification-status" role="status" hidden></p>`;

  memoryPanel.innerHTML = `
    ${option("freeVram", "chip", "Free VRAM", "Unload models when the ComfyUI queue is idle. The next job may take longer to start.",
      [["off", "Off"], ["after-queue", "After queue"], ["5", "After 5 minutes"], ["15", "After 15 minutes"], ["30", "After 30 minutes"]])}`;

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

  const fields = [generalPanel, appearancePanel, queuePanel, memoryPanel].flatMap((panel) => [...panel.querySelectorAll("[data-preference]")]);
  const startupWorkspaceSelect = generalPanel.querySelector("#app-settings-startup-workspace");
  const visibleChecks = [...appearancePanel.querySelectorAll(".app-settings-workspaces input")];
  const visibleWorkspaces = () => visibleChecks.filter((field) => field.checked).map((field) => field.value);
  const notifications = queuePanel.querySelector("#app-settings-desktop-notifications");
  const notificationStatus = queuePanel.querySelector("#app-settings-notification-status");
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
    const basename = prefix || { video: "VideoGeneration", "video-edit": "VideoEdit", post: "PostProcessing" }[id] || "Image";
    fileExample.value = ["output", folder, `${basename}_00001.${id.startsWith("video") ? "mp4" : "png"}`].filter(Boolean).join("/");
  }

  function showWorkspace() {
    inputField.hidden = workspace.value === "generation";
    for (const field of storageFields) field.value = tabs[workspace.value]?.[field.dataset.appSettingsStorage] ?? "";
    showFileExample();
  }

  function syncVisibleWorkspaces() {
    const visible = visibleWorkspaces();
    for (const field of visibleChecks) field.disabled = field.checked && visible.length === 1;
    for (const item of startupWorkspaceSelect.options) item.disabled = item.value !== "last" && !visible.includes(item.value);
    if (startupWorkspaceSelect.selectedOptions[0]?.disabled) startupWorkspaceSelect.value = visible[0];
  }

  function syncPermission() {
    const permission = globalThis.Notification?.permission;
    notifications.disabled = !permission || permission === "denied";
    if (permission !== "granted") notifications.checked = false;
    notificationStatus.hidden = !notifications.disabled;
    notificationStatus.textContent = !permission ? "This browser does not support desktop notifications."
      : "Allow notifications in your browser’s site settings to enable them here.";
  }

  for (const field of fields) field.addEventListener("change", onChange);
  for (const field of visibleChecks) field.addEventListener("change", () => {
    syncVisibleWorkspaces();
    onChange();
  });
  for (const field of themeInputs) field.addEventListener("change", () => { previewTheme(selectedTheme()); onChange(); });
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

  function show(preferences) {
    const { theme, normalizeLoraNames, autoFillLoras, loraFolders, storage, input, output, inputFolders = [], outputFolders = [], galleryDefault } = preferences;
    version++;
    for (const field of fields) {
      const value = preferences[field.dataset.preference];
      if (field.type === "checkbox") field.checked = value === true;
      else field.value = value ?? field.options[0].value;
    }
    for (const field of visibleChecks) field.checked = preferences.visibleWorkspaces?.includes(field.value) ?? true;
    syncVisibleWorkspaces();
    syncPermission();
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
    const values = Object.fromEntries(fields.map((field) =>
      [field.dataset.preference, field.type === "checkbox" ? field.checked : field.value]));
    return {
      ...values, recentSavesLimit: Number(values.recentSavesLimit), visibleWorkspaces: visibleWorkspaces(),
      normalizeLoraNames: loraNames.checked,
      autoFillLoras: civitai.checked,
      theme: selectedTheme(),
      loraFolders: { global: loraGlobal.checked, folders },
      storage: { tabs: { ...tabs }, galleryFolder: gallery.value.trim() },
    };
  }

  return { show, collect, syncPermission };
}
