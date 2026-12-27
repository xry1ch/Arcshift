const sizeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const sourceDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const modelEndpoint = "/api/setup/image-models";

function element(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function knownSize(bytes) {
  return Number.isFinite(bytes) && bytes > 0;
}

function sizeLabel(bytes) {
  if (!knownSize(bytes)) return "Size unavailable";
  if (bytes >= 1e9) return sizeNumber.format(bytes / 1e9) + " GB";
  if (bytes >= 1e6) return sizeNumber.format(bytes / 1e6) + " MB";
  return sizeNumber.format(bytes) + " B";
}

function totalSize(files) {
  const known = files.filter(({ bytes }) => knownSize(bytes));
  if (!known.length) return "Total size unavailable";
  const label = sizeLabel(known.reduce((sum, { bytes }) => sum + bytes, 0));
  return known.length === files.length ? label : label + " + unknown sizes";
}

function sourceLink(file) {
  let url;
  try { url = new URL(file.sourceUrl); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const huggingFace = url.hostname === "huggingface.co";
  if (huggingFace) url.pathname = url.pathname.replace("/resolve/", "/blob/");
  const provider = huggingFace ? "Hugging Face" : "Source";
  const link = element("a", "setup-model-source");
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = file.sourceFilename ? `${provider} · ${file.sourceFilename}` : provider;
  link.setAttribute("aria-label", `Open ${provider} for ${file.name} in a new tab`);
  if (huggingFace) {
    const mark = element("img", "setup-model-source-mark");
    mark.src = "/huggingface.svg";
    mark.alt = "";
    link.append(mark);
  }
  const arrow = element("span", "setup-model-source-arrow", "↗");
  arrow.setAttribute("aria-hidden", "true");
  link.append(arrow);
  return link;
}

export function nodePackRows(packs, { byFeature = false } = {}) {
  return packs.map((pack) => {
    const row = element("li", "setup-model-file");
    const info = element("span", "setup-model-file-info");
    const failed = pack.failedChecks?.length > 0;
    const feature = byFeature && pack.feature;
    const detail = [
      feature && pack.name,
      pack.source === "bundled" ? "Included with Arcshift" : pack.source === "core" ? "Part of ComfyUI" : pack.version && "Version " + pack.version,
      !feature && !pack.required && (pack.feature ? pack.feature + " (optional)" : "Optional"),
    ].filter(Boolean).join(" · ");
    info.append(element("strong", "", feature || pack.name), element("small", "setup-node-detail", detail));
    const meta = element("div", "setup-model-file-meta");
    const status = element("span", "setup-model-file-status", pack.installed ? "Ready"
      : failed ? "Check failed" : pack.restartRequired ? "Restart needed"
        : pack.source === "core" ? "Update ComfyUI" : pack.source === "bundled" ? "Restart through Arcshift" : "Missing");
    status.toggleAttribute("data-installed", pack.installed);
    status.toggleAttribute("data-check-failed", failed);
    meta.append(status);
    const link = sourceLink({ ...pack, sourceUrl: pack.url });
    if (link) meta.append(link);
    if (!pack.installed && pack.missing?.length) status.title = "Missing nodes: " + pack.missing.join(", ");
    row.append(info, meta);
    if (failed) row.append(element("small", "setup-model-file-error", "Could not verify " + pack.failedChecks.join(", ") + "."));
    return row;
  });
}

export const canInstallNode = (pack) => !pack.installed && !pack.restartRequired && pack.source === "external" && pack.installable !== false;
export const needsNodeRestart = ({ installed, restartRequired, source, failedChecks }) =>
  !installed && !failedChecks?.length && (restartRequired || source === "bundled");
const restartMessage = (available) => available ? "Restart ComfyUI after jobs finish to load the installed nodes."
  : "After jobs finish, close ComfyUI and reopen Arcshift with Start Arcshift.bat. Then check again.";

export function nodeSetupMessage(packs, installAvailable, restartAvailable) {
  if (packs.some(({ failedChecks }) => failedChecks?.length)) return "Could not verify some ComfyUI nodes. Check again.";
  if (packs.some(needsNodeRestart)) return restartMessage(restartAvailable);
  if (packs.some(({ source }) => source === "core")) return "Update ComfyUI to use these nodes, then check again.";
  if (packs.some(canInstallNode) && installAvailable) return "Install the missing ComfyUI nodes, then check again.";
  return "Open the source for each missing pack to install it, then check again.";
}

export function nodeInstallMessage(result, packs, restartAvailable) {
  const failures = (result.results || []).filter(({ status }) => status === "failed").map(({ id, error }) => {
    const name = packs.find((pack) => pack.id === id)?.name || id;
    return name + ": " + (error || "Installation failed.");
  });
  const messages = result.restartRequired ? [...failures, restartMessage(restartAvailable)] : failures;
  return { text: messages.join(" "), tone: failures.length ? "error" : "success" };
}

function modelPath(file) {
  return (file.installed && file.location || file.filename).replaceAll("\\", "/");
}

const available = (file) => file.installed || file.location;

export function fileRow(file, setSelected) {
  const row = element("li", "setup-model-file");
  const select = setSelected ? element("label", "setup-file-check") : element("div", "setup-file-detail");
  const toggle = element("input");
  toggle.type = "checkbox";
  toggle.setAttribute("aria-label", `Select ${file.name}`);
  if (setSelected) {
    toggle.addEventListener("change", () => setSelected(file.id, toggle.checked));
    select.append(toggle);
  }
  const info = element("span", "setup-model-file-info");
  const filename = element("code", "setup-model-filename");
  info.append(element("strong", "", file.name), filename);
  select.append(info);
  const meta = element("div", "setup-model-file-meta");
  const status = element("span", "setup-model-file-status");
  meta.append(status, element("span", "setup-model-file-size", sizeLabel(file.bytes)));
  if (file.sourceDate && !Number.isNaN(Date.parse(file.sourceDate))) {
    const time = element("time", "setup-model-source-date", sourceDate.format(new Date(file.sourceDate)));
    time.dateTime = file.sourceDate;
    time.title = "Published on Hugging Face";
    meta.append(time);
  }
  const link = sourceLink(file);
  if (link) meta.append(link);
  const progress = element("progress", "setup-model-file-progress");
  progress.max = 100;
  progress.setAttribute("aria-label", `Download progress for ${file.name}`);
  progress.hidden = true;
  const error = element("small", "setup-model-file-error");
  error.hidden = true;
  row.append(select, meta, progress, error);
  return { row, toggle, filename, status, progress, error };
}

export const isDownloading = (file) => file.downloadStatus
  ? file.downloadStatus === "queued" || file.downloadStatus === "downloading"
  : Number.isFinite(file.progress) && file.progress < 100;
export const downloadFailed = (file) => !file.installed && file.downloadStatus === "failed";
export function downloadFailure(files) {
  const failed = files.find(downloadFailed);
  return failed ? `Could not download ${failed.name}. ${failed.downloadError || "Try downloading it again."}` : "";
}

export function updateFileRow(view, file, showPath = false) {
  const relativePath = modelPath(file);
  const active = isDownloading(file);
  const failed = downloadFailed(file);
  view.row.toggleAttribute("data-downloading", active);
  view.row.toggleAttribute("data-complete", file.progress === 100 && file.installed);
  const destination = relativePath.startsWith("@root/") ? "models/" + relativePath.slice(6) : `models/${file.folder}/${relativePath}`;
  if (view.filename.title !== destination) {
    view.filename.textContent = showPath ? destination : relativePath.split("/").at(-1);
    view.filename.title = destination;
  }
  let state = file.installed ? (file.simulated ? "Simulated" : "Installed") : file.location ? "Compatible" : "Missing";
  if (file.needsRefresh) state = "Not loaded";
  view.status.title = !file.installed && file.location ? "Using " + file.location.replace(/^@root\//, "models/") : "";
  if (failed) state = "Download failed";
  if (active) state = Number.isFinite(file.progress) ? `${Math.floor(file.progress)}%` : "Downloading";
  if (file.downloadStatus === "queued") state = "Queued";
  view.status.textContent = state;
  view.status.toggleAttribute("data-installed", !!available(file) && !file.needsRefresh);
  view.progress.hidden = failed || (!active && !Number.isFinite(file.progress));
  if (Number.isFinite(file.progress)) view.progress.value = file.progress;
  else view.progress.removeAttribute("value");
  const error = failed ? file.downloadError : "";
  if (view.error.textContent !== (error || "")) view.error.textContent = error || "";
  view.error.hidden = !error;
}
const fieldNames = {
  model: "checkpoint", textEncoder: "text encoder", vae: "VAE", audioVae: "audio VAE",
  lora: "LoRA", vision: "vision model", sam: "SAM 3.1",
};
const workspaceLabels = {
  generation: "Image Generation", "h3-generation": "Image Generation", i2i: "Image 2 Image",
  edit: "Image Edit", "qwen-edit": "Image Edit", "h3-edit": "Image Edit",
  character: "Photo Remix", "character-swap": "Character Swap", video: "Video Generation",
  "video-edit": "Video Edit", post: "Post Processing",
};
const missingNodes = (pack) => pack.nodePacks.filter(({ required, installed }) => required && !installed);
const ready = (pack) => !pack.missing.length && !pack.needsRefresh && !missingNodes(pack).length;
const unique = (items) => [...new Map(items.map((item) => [item.id, item])).values()];

function requirements(pack) {
  const nodes = missingNodes(pack);
  const parts = [];
  if (pack.missing.length) parts.push("Missing " + pack.missing.map((field) => fieldNames[field]).join(", "));
  if (nodes.some(({ failedChecks }) => failedChecks?.length)) parts.push("Node check failed");
  else if (pack.needsRefresh || nodes.some(needsNodeRestart)) parts.push("Restart needed");
  else if (nodes.length) parts.push(nodes.length + (nodes.length === 1 ? " node pack missing" : " node packs missing"));
  return parts.join(" · ") || "Ready";
}

// Pick one file per setting. Prefer a compatible local checkpoint over a second download.
function recommendedFiles(pack) {
  const bySetting = new Map();
  for (const file of pack.files) {
    const current = bySetting.get(file.setting);
    if (!current || (!available(current) && available(file)) || (current.needsRefresh && available(file) && !file.needsRefresh)) {
      bySetting.set(file.setting, file);
    }
  }
  return [...bySetting.values()].map(({ id }) => id);
}

function initialSelection(packs, goals, saved, preferredWorkspace) {
  const choices = {};
  for (const goal of goals) {
    const candidates = packs.filter((pack) => pack.goals.includes(goal));
    const linked = candidates.filter((pack) => pack.workspaces.includes(preferredWorkspace));
    const preferred = linked.find(ready) || linked[0] || candidates.find(ready) || candidates[0];
    const prior = candidates.some(({ id }) => Array.isArray(saved?.[id]) && saved[id].length);
    for (const pack of candidates) {
      if (Array.isArray(saved?.[pack.id])) {
        choices[pack.id] = pack.files.filter(({ id }) => saved[pack.id].includes(id)).map(({ id }) => id);
      } else if (!prior && preferred === pack) choices[pack.id] = recommendedFiles(pack);
    }
  }
  return choices;
}

function modelUrl(goals, locate) {
  const query = new URLSearchParams({ stage: "workspaces" });
  for (const goal of goals) query.append("goal", goal);
  if (locate) query.set("locate", "1");
  return modelEndpoint + "?" + query;
}

export function createModelSetup({ api, onAdvance, saveSelection, restart }) {
  const find = (id) => document.getElementById("setup-" + id);
  const cards = find("model-packs"), status = find("models-status");
  const locate = find("models-locate"), download = find("models-download");
  const downloadLabel = download.querySelector("[data-label]");
  const installNodes = find("nodes-install"), checkNodes = find("nodes-check"), restartNodes = find("nodes-restart");
  const back = find("models-back"), next = find("models-continue"), skip = find("models-skip");
  const extras = find("extras"), optionalStatus = find("optional-status");
  const views = new Map();
  let goals, hardware, preferredWorkspace, selections = {}, packs = [], busy = false, loaded = false;
  let simulated, downloadAvailable, nodeInstallAvailable, nodeRestartAvailable;

  function useResponse(data) {
    ({ packs, simulated, downloadAvailable, nodeInstallAvailable, nodeRestartAvailable } = data);
  }

  const chosen = (pack) => pack.id === "post" || selections[pack.id]?.length > 0;
  const selected = (pack, file) => selections[pack.id]?.includes(file.id);
  const missingFiles = () => unique(packs.flatMap((pack) => pack.files.filter((file) => !available(file) && selected(pack, file))));
  const requiredNodes = () => unique(packs.filter(chosen).flatMap(missingNodes));
  const downloading = () => packs.some(({ files }) => files.some(isDownloading));
  const enoughDisk = (files) => hardware?.disk == null || files.reduce((total, file) => total + (file.bytes || 0), 0) <= hardware.disk;

  function message(text, tone = "", target = status) {
    target.hidden = !text;
    if (target.textContent !== text) target.textContent = text;
    target.dataset.tone = tone;
  }

  function controls() {
    const missing = missingFiles(), nodes = requiredNodes();
    back.disabled = locate.disabled = busy;
    const hasFiles = packs.some((pack) => pack.files.length);
    locate.hidden = loaded && !hasFiles;
    download.hidden = !hasFiles || (!simulated && !downloadAvailable);
    download.disabled = busy || !missing.length || !enoughDisk(missing);
    downloadLabel.textContent = simulated ? "Simulate download" : missing.some(downloadFailed) ? "Retry download" : "Download selected";
    installNodes.hidden = !nodeInstallAvailable || !nodes.some(canInstallNode);
    restartNodes.hidden = !nodeRestartAvailable || !(nodes.some(needsNodeRestart) || packs.some((pack) => chosen(pack) && pack.needsRefresh));
    installNodes.disabled = checkNodes.disabled = restartNodes.disabled = busy;
    checkNodes.hidden = !nodes.length && !packs.some((pack) => pack.nodePacks.some(({ failedChecks }) => failedChecks?.length));
    const incomplete = !packs.some(chosen) || missing.length || packs.some((pack) => chosen(pack) && !ready(pack));
    next.disabled = busy || !loaded || !!incomplete;
    skip.hidden = !incomplete || (!loaded && busy);
    skip.disabled = busy;
    for (const pack of packs) {
      const view = views.get(pack.id);
      if (!view) continue;
      const { card, toggle, meta, rows, nodeList } = view;
      if (nodeList) {
        const dependencies = pack.nodePacks.filter(({ required }) => required);
        const signature = JSON.stringify(dependencies);
        if (nodeList.dataset.status !== signature) {
          nodeList.replaceChildren(...nodePackRows(dependencies));
          nodeList.dataset.status = signature;
        }
      }
      card.toggleAttribute("data-ready", ready(pack));
      card.toggleAttribute("data-selected", chosen(pack));
      meta.toggleAttribute("data-check-failed", missingNodes(pack).some(({ failedChecks }) => failedChecks?.length));
      meta.textContent = requirements(pack);
      const pending = pack.files.filter((file) => !available(file) && selected(pack, file));
      if (pending.length) meta.textContent += " · " + totalSize(pending);
      if (toggle) {
        toggle.checked = chosen(pack);
        toggle.disabled = busy;
      }
      for (const file of pack.files) {
        const row = rows.get(file.id);
        row.toggle.checked = selected(pack, file);
        row.toggle.disabled = busy;
        row.row.toggleAttribute("data-selected", row.toggle.checked);
        updateFileRow(row, file);
      }
    }
  }

  function describeSelection() {
    const missing = missingFiles(), nodes = requiredNodes();
    const failure = downloadFailure(missing);
    const incomplete = packs.find((pack) => chosen(pack) && pack.missing.length);
    if (failure) message(failure, "error");
    else if (missing.length) {
      const count = missing.length + (missing.length === 1 ? " file" : " files");
      const action = !enoughDisk(missing) ? "Not enough free space. Reduce your selection or free space and locate files again."
        : missing.some((file) => file.requiresAuthentication) ? "Klein requires Hugging Face access and HF_TOKEN, or a local copy."
        : simulated ? "Downloads are simulated." : downloadAvailable ? "Download or locate existing files." : "Locate existing files or open their sources.";
      message(count + " to download · " + totalSize(missing) + ". " + action, enoughDisk(missing) ? "" : "error");
    } else if (incomplete) {
      message(incomplete.name + " still needs " + incomplete.missing.map((field) => fieldNames[field]).join(", ") + ". Select the missing files or set up later.");
    } else if (packs.some((pack) => chosen(pack) && pack.needsRefresh)) {
      message("Files found on disk. Restart ComfyUI to load them, then locate files again.");
    } else if (nodes.length) {
      message(nodeSetupMessage(nodes, nodeInstallAvailable, nodeRestartAvailable), nodes.some(({ failedChecks }) => failedChecks?.length) ? "error" : "");
    } else if (packs.some(chosen)) message("Selected workflows are ready.", "success");
    else message("Choose a workflow or set up later.");
    controls();
  }

  function change(pack, ids) {
    selections[pack.id] = ids;
    saveSelection(selections);
    describeSelection();
  }

  function render(initial) {
    const expanded = new Set([...cards.querySelectorAll("details[open]")].map((item) => item.dataset.pack));
    views.clear();
    cards.replaceChildren(...packs.map((pack) => {
      const card = element("article", "setup-model-pack");
      card.dataset.pack = pack.id;
      const header = element("header", "setup-model-header");
      const summary = element("div", "setup-model-summary");
      const meta = element("small", "setup-model-meta");
      const description = pack.id === "h3-reference" ? "Use pictures, video or audio as references"
        : pack.id === "h3-video" ? "Start from a prompt or first and last frames"
        : pack.id === "character-swap" ? "Reuse a saved identity in another image"
        : pack.id === "post" ? "Choose extra effects on the next step"
        : pack.workspaces.map((id) => workspaceLabels[id]).filter((name) => name !== pack.name).join(" · ");
      summary.append(element("strong", "setup-model-name", pack.name));
      if (description) summary.append(element("small", "setup-model-meta", description));
      summary.append(meta);
      header.append(summary);
      card.append(header);
      const rows = new Map();
      let toggle, details;
      if (pack.files.length) {
        const switchLabel = element("label", "switch");
        toggle = element("input");
        toggle.type = "checkbox";
        toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-label", "Install " + pack.name);
        switchLabel.append(toggle, element("span"));
        header.append(switchLabel);
        details = element("details", "setup-model-files");
        details.dataset.pack = pack.id;
        details.open = expanded.has(pack.id) || pack.files.some((file) => isDownloading(file) || downloadFailed(file))
          || (initial && chosen(pack) && !ready(pack) && packs.filter(chosen).length === 1);
        const list = element("ul");
        for (const file of pack.files) {
          const view = fileRow(file, (id, checked) => {
            const ids = new Set(selections[pack.id]);
            if (checked) ids.add(id);
            else ids.delete(id);
            change(pack, [...ids]);
          });
          rows.set(file.id, view);
          list.append(view.row);
        }
        const label = pack.id === "krea2" ? "Files and sources · One checkpoint is enough" : "Files and sources";
        details.append(element("summary", "", label), list);
        card.append(details);
        toggle.addEventListener("change", () => {
          if (toggle.checked) details.open = true;
          change(pack, toggle.checked ? recommendedFiles(packs.find((current) => current.id === pack.id)) : []);
        });
      }
      const nodes = element("details", "setup-model-files setup-node-section");
      nodes.dataset.pack = pack.id + "-nodes";
      nodes.open = expanded.has(nodes.dataset.pack) || (initial && chosen(pack) && missingNodes(pack).length > 0);
      const nodeList = element("ul");
      nodes.append(element("summary", "", "Required ComfyUI nodes"), nodeList);
      card.append(nodes);
      views.set(pack.id, { card, toggle, meta, details, rows, nodeList });
      return card;
    }));
    controls();
  }

  async function check(locate = false) {
    const data = await api(modelUrl(goals, locate), undefined, 30_000);
    useResponse(data);
    return data;
  }

  async function followDownload() {
    while (downloading()) {
      await new Promise((resolve) => setTimeout(resolve, simulated ? 300 : 800));
      if (simulated) await check();
      else {
        const { progress } = await api(modelUrl(goals) + "&progress=1");
        for (const file of packs.flatMap((pack) => pack.files).filter(isDownloading)) {
          Object.assign(file, progress[file.id] || { downloadStatus: "stopped" });
        }
      }
      controls();
    }
    if (!simulated) await check();
    describeSelection();
  }

  async function run(action, target = status) {
    if (busy) return;
    busy = true;
    controls();
    if (target === optionalStatus) find("optional").inert = true;
    try { await action(); }
    catch (error) { message(error.message, "error", target); }
    finally {
      busy = false;
      if (target === optionalStatus) find("optional").inert = false;
      controls();
    }
  }

  function load(locate = false, saved) {
    return run(async () => {
      message("Checking ComfyUI models and nodes…", "working");
      const data = await check(locate);
      if (locate && hardware) {
        const updated = await api("/api/setup/hardware").catch(() => null);
        if (updated?.hardware) hardware = updated.hardware;
      }
      if (!loaded) {
        selections = initialSelection(packs, goals, saved || data.selected, preferredWorkspace);
        saveSelection(selections);
      }
      render(!loaded);
      loaded = true;
      if (downloading()) {
        message(simulated ? "Resuming download simulation…" : "Downloading selected files…", "working");
        await followDownload();
      } else describeSelection();
    });
  }

  function open(nextGoals, specs, saved, preferred) {
    goals = nextGoals;
    hardware = specs;
    preferredWorkspace = preferred;
    packs = [];
    selections = {};
    loaded = false;
    views.clear();
    cards.replaceChildren();
    cards.scrollTop = 0;
    return load(false, saved);
  }

  locate.addEventListener("click", () => void load(true));
  checkNodes.addEventListener("click", () => void load());
  for (const button of [restartNodes, find("optional-restart")]) {
    const target = button === restartNodes ? status : optionalStatus;
    button.addEventListener("click", () => void run(async () => {
      message("Restarting Arcshift and ComfyUI…", "working", target);
      await restart();
    }, target));
  }

  function install(nodes, optional = false) {
    const target = optional ? optionalStatus : status;
    return run(async () => {
      const ids = nodes.filter(canInstallNode).map(({ id }) => id);
      if (!nodeInstallAvailable || !ids.length) return;
      message("Installing ComfyUI nodes…", "working", target);
      const result = await api("/api/setup/nodes", { ids }, 600_000);
      await check();
      if (optional) renderOptional();
      else {
        render(false);
        describeSelection();
      }
      const outcome = nodeInstallMessage(result, nodes, nodeRestartAvailable);
      if (outcome.text) message(outcome.text, outcome.tone, target);
    }, target);
  }
  installNodes.addEventListener("click", () => void install(requiredNodes()));

  download.addEventListener("click", () => void run(async () => {
    const files = missingFiles();
    if ((!simulated && !downloadAvailable) || !files.length || !enoughDisk(files)) return;
    for (const pack of packs) {
      if (pack.files.some((file) => selected(pack, file) && !available(file))) views.get(pack.id).details.open = true;
    }
    message((simulated ? "Simulating download" : "Downloading selected files") + " · " + totalSize(files), "working");
    useResponse(await api(modelUrl(goals), { files: files.map(({ id }) => id) }, 30_000));
    controls();
    await followDownload();
  }));

  for (const button of [skip, next]) button.addEventListener("click", () => void run(async () => {
    const completed = {};
    for (const pack of packs.filter(chosen)) {
      if (!ready(pack)) continue;
      completed[pack.id] = pack.files.filter((file) => available(file) && selected(pack, file)).map((file) => file.id);
    }
    await onAdvance({ stage: "workspaces", goals, selections: completed });
  }));

  function renderOptional() {
    const visible = packs.filter(chosen);
    const nodes = unique((visible.length ? visible : packs).flatMap((pack) => pack.nodePacks.filter(({ required }) => !required)));
    const kj = nodes.find(({ id }) => id === "comfyui-kjnodes");
    const reduced = hardware?.vram && hardware.vram <= 16 * 1024 ** 3;
    const hint = !packs.length ? "Could not verify additional nodes. Check again or continue without them."
      : kj && reduced ? (kj.installed ? "Low VRAM is available for Video Generation." : "For this GPU, consider installing KJNodes for Low VRAM.") : "";
    message(hint, "", optionalStatus);
    const list = element("ul", "setup-model-pack");
    for (const node of nodes) {
      const [row] = nodePackRows([node], { byFeature: true });
      if (nodeInstallAvailable && canInstallNode(node)) {
        const button = element("button", "text-button", "Install");
        button.type = "button";
        button.setAttribute("aria-label", "Install " + node.name);
        button.addEventListener("click", () => void install([node], true));
        row.querySelector(".setup-model-file-meta").append(button);
      }
      list.append(row);
    }
    extras.replaceChildren(list);
    find("optional-restart").hidden = !nodeRestartAvailable || !nodes.some(needsNodeRestart);
    find("lm").hidden = !goals.some((goal) => ["generation", "edit", "character", "video"].includes(goal));
    find("lm-check").hidden = simulated;
  }

  find("optional-check").addEventListener("click", () => void run(async () => {
    message("Checking optional nodes…", "working", optionalStatus);
    await check();
    renderOptional();
  }, optionalStatus));

  find("lm-check").addEventListener("click", async ({ currentTarget: button }) => {
    const target = find("lm-status");
    button.disabled = true;
    message("Checking the local LM Studio server…", "working", target);
    try {
      const { models } = await api("/api/enhance/models", undefined, 6000);
      message(models.length ? "Connected · " + models.length + (models.length === 1 ? " model" : " models")
        : "Connected. Load a model in LM Studio to start.", "success", target);
    } catch {
      message("Start the local server in LM Studio and load a model, or continue without it.", "", target);
    } finally { button.disabled = false; }
  });

  async function optional(nextGoals, specs, saved) {
    if (!loaded || goals.join() !== nextGoals.join()) await open(nextGoals, specs, saved);
    renderOptional();
  }

  async function summary(nextGoals, saved, preferred, linkedGoal) {
    const goalsToCheck = [...new Set([...nextGoals, ...(linkedGoal ? [linkedGoal] : [])])];
    const data = await api(modelUrl(goalsToCheck, true), undefined, 30_000);
    const choices = initialSelection(data.packs, nextGoals, saved || data.selected, preferred);
    const activePack = (pack) => pack.id === "post" || choices[pack.id]?.length > 0;
    const activeGoals = new Set(data.packs.filter(activePack).flatMap((pack) => pack.goals));
    const entries = new Map();
    for (const pack of data.packs) {
      const active = activePack(pack);
      for (const id of pack.workspaces) {
        if (id !== preferred && !pack.goals.some((goal) => nextGoals.includes(goal))) continue;
        if (id !== preferred && !active && !ready(pack) && pack.goals.every((goal) => activeGoals.has(goal))) continue;
        // FL2VA and REF2VA open the same workspace. Prefer a working mode, then the selected one.
        const rank = Number(ready(pack)) * 2 + Number(active);
        if (entries.get(id)?.rank >= rank) continue;
        const label = workspaceLabels[id];
        const name = label === pack.name ? label : label + " · " + pack.name;
        const extras = pack.nodePacks.filter(({ required, installed }) => !required && !installed).length;
        const state = requirements(pack) + (extras && ready(pack) ? " · " + extras + (extras === 1 ? " optional node pack missing" : " optional node packs missing") : "");
        entries.set(id, { id, name, ready: ready(pack), active, state, rank });
      }
    }
    const items = [...entries.values()];
    const target = items.find((item) => item.id === preferred) || items.find((item) => item.ready && item.active)
      || items.find((item) => item.ready) || items.find((item) => item.active) || items[0];
    const results = find("results");
    results.replaceChildren(...items.map((item) => {
      const row = element("label", "setup-model-pack setup-model-header");
      const option = element("input");
      option.type = "radio";
      option.name = "setup-workspace";
      option.value = item.id;
      option.checked = item === target;
      const info = element("span", "setup-model-summary");
      info.append(element("strong", "setup-model-name", item.name), element("small", "setup-model-meta", item.state));
      row.toggleAttribute("data-ready", item.ready);
      row.append(option, info);
      return row;
    }));
    results.scrollTop = 0;
    const available = items.filter((item) => item.ready).length;
    return available ? (items.length === 1 ? "Your workspace is ready" : available + " of " + items.length + " workspaces ready") + (data.simulated ? " in this preview." : ".")
      : "You can open a workspace now and finish its setup later.";
  }

  return { open, optional, summary, get busy() { return busy; } };
}
