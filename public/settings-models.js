import { downloadFailed, downloadFailure, fileRow, isDownloading, updateFileRow } from "./onboarding-models.js";

const stages = [
  ["models", "Image Generation"],
  ["edit", "Image Edit"],
  ["character-swap", "Character Swap"],
  ["video", "Video Generation"],
  ["h3-reference", "Video References"],
  ["video-edit", "Video Edit"],
];

function element(tag, className = "", content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content) node.textContent = content;
  return node;
}

function button(className, label) {
  const control = element("button", className, label);
  control.type = "button";
  return control;
}

export function createSettingsModels({ panel, api, onChange }) {
  const switcher = element("fieldset", "segment-control");
  switcher.append(element("legend", "sr-only", "Model workflows"));
  const options = element("div", "segment-options app-settings-model-stages");
  switcher.append(options);
  const sections = element("div", "app-settings-model-sections");
  panel.append(switcher, sections);

  const states = stages.map(([stage, name], index) => {
    const option = element("label");
    const input = element("input");
    input.type = "radio";
    input.name = "app-settings-model-stage";
    input.value = stage;
    input.checked = index === 0;
    option.append(input, element("span", "", name));
    options.append(option);

    const section = element("section", "app-settings-model-section");
    section.hidden = index !== 0;
    section.setAttribute("aria-label", name);
    const actions = element("div", "setup-model-tools app-settings-model-actions");
    const locate = button("text-button", "Locate files");
    const download = button("accept-button", "Download selected");
    actions.append(locate, download);
    const status = element("p", "setup-step-status app-settings-model-status");
    status.setAttribute("role", "status");
    status.hidden = true;
    const cards = element("div", "setup-model-packs app-settings-model-packs");
    section.append(actions, status, cards);
    sections.append(section);

    const state = {
      stage, section, cards, status, locate, download, selected: new Set(), views: new Map(),
      packs: [], busy: false, polling: false, simulated: false, downloadAvailable: false,
    };
    input.addEventListener("change", () => {
      if (!input.checked) return;
      active = state;
      for (const other of states) other.section.hidden = other !== state;
      void load();
    });
    locate.addEventListener("click", () => void check(state, true));
    download.addEventListener("click", () => void install(state));
    return state;
  });
  let active = states[0];

  const endpoint = (state, locate = false) => `/api/setup/image-models?stage=${state.stage}${locate ? "&locate=1" : ""}`;
  const files = (state) => state.packs.flatMap(({ files }) => files);
  const installed = (state) => new Set(files(state).filter((file) => file.installed).map(({ id }) => id));
  const canDownload = (state) => state.simulated || state.downloadAvailable;
  const missing = (state) => files(state).filter(({ id, installed }) => !installed && state.selected.has(id));
  states.forEach(controls);

  function message(state, content, tone = "") {
    if (state.status.textContent !== content) state.status.textContent = content;
    state.status.hidden = !content;
    state.status.dataset.tone = tone;
  }

  function controls(state) {
    const busy = state.busy || state.polling;
    const selection = missing(state);
    state.locate.disabled = busy;
    state.download.hidden = !canDownload(state);
    state.download.disabled = busy || !selection.length;
    state.download.textContent = state.simulated ? "Simulate download"
      : selection.some(downloadFailed) ? "Retry download" : "Download selected";
    for (const pack of state.packs) {
      const { card, meta, rows } = state.views.get(pack.id);
      const ready = pack.files.filter((file) => file.installed || file.location).length;
      const alternatives = pack.files.some((file) => !file.installed && file.location);
      const complete = pack.missing.length === 0;
      meta.textContent = complete && ready !== pack.files.length ? "Required files ready · One checkpoint is enough"
        : `${ready} of ${pack.files.length} ${alternatives ? "ready" : "installed"}`;
      card.toggleAttribute("data-ready", complete);
      for (const file of pack.files) {
        const row = rows.get(file.id);
        const selected = state.selected.has(file.id);
        row.toggle.checked = selected || file.installed;
        row.toggle.disabled = busy || file.installed;
        row.row.toggleAttribute("data-selected", selected && !file.installed);
        updateFileRow(row, file);
      }
    }
  }

  function render(state, data) {
    state.packs = data.packs;
    state.simulated = data.simulated === true;
    state.downloadAvailable = data.downloadAvailable === true;
    for (const pack of state.packs) {
      if (state.views.has(pack.id)) continue;
      const card = element("article", "setup-model-pack");
      const header = element("header", "setup-model-header");
      const meta = element("small", "setup-model-meta");
      header.append(element("strong", "setup-model-name", pack.name), meta);
      const details = element("details", "setup-model-files");
      details.open = pack.files.some((file) => !file.installed);
      const list = element("ul");
      const rows = new Map(pack.files.map((file) => {
        const view = fileRow(file, canDownload(state) ? (id, checked) => {
          if (checked) state.selected.add(id);
          else state.selected.delete(id);
          describe(state);
          controls(state);
        } : null);
        list.append(view.row);
        return [file.id, view];
      }));
      details.append(element("summary", "", "Files and sources"), list);
      card.append(header, details);
      state.cards.append(card);
      state.views.set(pack.id, { card, meta, rows });
    }
    controls(state);
  }

  function describe(state) {
    const selection = missing(state);
    const failure = downloadFailure(files(state));
    const count = selection.length;
    if (failure) message(state, failure, "error");
    else if (count) message(state, `${count} ${count === 1 ? "file" : "files"} selected`);
    else if (!canDownload(state)) message(state, "Use the source links to get model files, then select Locate files.");
    else message(state, "");
  }

  async function poll(state, before) {
    state.polling = true;
    controls(state);
    message(state, state.simulated ? "Simulating downloads…" : "Downloading model files…", "working");
    try {
      while (files(state).some(isDownloading)) {
        await new Promise((resolve) => setTimeout(resolve, state.simulated ? 300 : 800));
        render(state, await api(endpoint(state)));
      }
      if (!state.simulated) render(state, await api(endpoint(state)));
      const changed = files(state).some((file) => file.installed && !before.has(file.id));
      if (changed) await onChange?.();
      const failure = downloadFailure(files(state));
      if (failure) message(state, failure, "error");
      else if (changed) message(state, state.simulated ? "Simulation complete." : "Downloads complete.", "success");
      else describe(state);
    } catch (error) {
      message(state, error.message, "error");
    } finally {
      state.polling = false;
      controls(state);
    }
  }

  async function check(state, locate = false) {
    if (state.busy || state.polling) return;
    state.busy = true;
    controls(state);
    message(state, "Checking model files…", "working");
    try {
      render(state, await api(endpoint(state, locate)));
      if (files(state).some(isDownloading)) void poll(state, installed(state));
      else {
        if (locate) await onChange?.();
        describe(state);
      }
    } catch (error) {
      message(state, error.message, "error");
    } finally {
      state.busy = false;
      controls(state);
    }
  }

  async function install(state) {
    const selection = missing(state);
    if (state.busy || state.polling || !canDownload(state) || !selection.length) return;
    state.busy = true;
    controls(state);
    const before = installed(state);
    message(state, state.simulated ? "Starting simulation…" : "Starting downloads…", "working");
    try {
      render(state, await api(endpoint(state), { files: selection.map(({ id }) => id) }));
      void poll(state, before);
    } catch (error) {
      message(state, error.message, "error");
    } finally {
      state.busy = false;
      controls(state);
    }
  }

  function load() { return check(active); }
  return { load };
}
