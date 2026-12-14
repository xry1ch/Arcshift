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

export function nodePackRows(packs) {
  return packs.map((pack) => {
    const row = element("li", "setup-model-file");
    const info = element("span", "setup-model-file-info");
    const failed = pack.failedChecks?.length > 0;
    const detail = [
      pack.source === "bundled" ? "Included with Arcshift" : pack.source === "core" ? "Part of ComfyUI" : pack.version && "Version " + pack.version,
      !pack.required && (pack.feature ? pack.feature + " (optional)" : "Optional"),
    ].filter(Boolean).join(" · ");
    info.append(element("strong", "", pack.name), element("small", "setup-node-detail", detail));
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
  view.status.title = !file.installed && file.location ? "Using " + file.location.replace(/^@root\//, "models/") : "";
  if (failed) state = "Download failed";
  if (active) state = Number.isFinite(file.progress) ? `${Math.floor(file.progress)}%` : "Downloading";
  if (file.downloadStatus === "queued") state = "Queued";
  view.status.textContent = state;
  view.status.toggleAttribute("data-installed", !!available(file));
  view.progress.hidden = failed || (!active && !Number.isFinite(file.progress));
  if (Number.isFinite(file.progress)) view.progress.value = file.progress;
  else view.progress.removeAttribute("value");
  const error = failed ? file.downloadError : "";
  if (view.error.textContent !== (error || "")) view.error.textContent = error || "";
  view.error.hidden = !error;
}
const nextLabels = new Map([
  ["models", "Continue to Image Edit"],
  ["edit", "Continue to Video Generation"],
  ["video", "Continue to LoRA Folders"],
]);

export function createImageModelSetup({ api, onAdvance, readSelection, saveSelection, restart }) {
  const cards = document.querySelector("#setup-model-packs");
  const status = document.querySelector("#setup-models-status");
  const locate = document.querySelector("#setup-models-locate");
  const download = document.querySelector("#setup-models-download");
  const downloadLabel = download.querySelector("[data-label]");
  const installNodes = document.querySelector("#setup-nodes-install");
  const checkNodes = document.querySelector("#setup-nodes-check");
  const restartNodes = document.querySelector("#setup-nodes-restart");
  const back = document.querySelector("#setup-models-back");
  const next = document.querySelector("#setup-models-continue");
  const nextLabel = next.querySelector("[data-label]") || next;
  const selections = new Map();
  const views = new Map();
  let stage, selected = new Set();
  let packs = [], simulated = false, downloadAvailable = false, busy = false, loaded = false;
  let nodeInstallAvailable = false, nodeRestartAvailable = false;

  const endpoint = (locate = false) => `${modelEndpoint}?stage=${stage}${locate ? "&locate=1" : ""}`;
  const canDownload = () => simulated || downloadAvailable;

  function useResponse(data) {
    ({ packs } = data);
    simulated = data.simulated === true;
    downloadAvailable = data.downloadAvailable === true;
    nodeInstallAvailable = data.nodeInstallAvailable === true;
    nodeRestartAvailable = data.nodeRestartAvailable === true;
  }

  function missingNodes() {
    return [...new Map(packs.filter(({ files }) => files.some(({ id }) => selected.has(id)))
      .flatMap(({ nodePacks = [] }) => nodePacks.filter(({ required, installed }) => required && !installed).map((pack) => [pack.id, pack]))).values()];
  }

  function missingFiles() {
    return packs.flatMap(({ files }) => files.filter((file) => !available(file) && selected.has(file.id)));
  }

  function message(text, tone = "") {
    status.hidden = !text;
    if (status.textContent !== text) status.textContent = text;
    status.dataset.tone = tone;
  }

  function controls() {
    const missing = missingFiles();
    back.disabled = busy;
    locate.disabled = busy;
    download.hidden = !canDownload();
    download.disabled = busy || !missing.length;
    downloadLabel.textContent = simulated ? "Simulate download" : missing.some(downloadFailed) ? "Retry download" : "Download selected";
    const nodes = missingNodes();
    installNodes.hidden = !nodeInstallAvailable || !nodes.some(canInstallNode);
    restartNodes.hidden = !nodeRestartAvailable || !nodes.some(needsNodeRestart);
    installNodes.disabled = checkNodes.disabled = restartNodes.disabled = busy;
    checkNodes.hidden = !nodes.length && !packs.some(({ nodePacks = [] }) => nodePacks.some(({ failedChecks }) => failedChecks?.length));
    next.disabled = busy || !loaded || missing.length > 0 || nodes.length > 0;
    nextLabel.textContent = nextLabels.get(stage);
    for (const pack of packs) {
      const { card, toggle, meta, rows, nodeList } = views.get(pack.id);
      if (nodeList) {
        const nodePacks = pack.nodePacks || [];
        const signature = JSON.stringify(nodePacks);
        if (nodeList.dataset.status !== signature) {
          nodeList.replaceChildren(...nodePackRows(nodePacks));
          nodeList.dataset.status = signature;
        }
      }
      const availableFiles = pack.files;
      const selectedFiles = availableFiles.filter(({ id }) => selected.has(id));
      const files = selectedFiles.length ? selectedFiles : availableFiles;
      const ready = files.filter(available).length;
      const partial = files.length < availableFiles.length;
      const missing = (pack.nodePacks || []).filter(({ installed, required }) => required && !installed);
      const checkFailed = missing.some(({ failedChecks }) => failedChecks?.length);
      card.toggleAttribute("data-ready", ready === files.length && !missing.length);
      meta.toggleAttribute("data-check-failed", checkFailed);
      card.toggleAttribute("data-selected", selectedFiles.length > 0);
      toggle.checked = selectedFiles.length > 0;
      toggle.disabled = busy;
      meta.textContent = `${ready}/${files.length} ${partial ? "selected " : ""}files ready · ${totalSize(files)}`;
      if (checkFailed) meta.textContent += " · Node check failed";
      else if (missing.length) meta.textContent += " · " + missing.length + (missing.length === 1 ? " node pack to set up" : " node packs to set up");
      for (const file of availableFiles) {
        const view = rows.get(file.id);
        view.toggle.checked = selected.has(file.id);
        view.toggle.disabled = busy;
        view.row.toggleAttribute("data-selected", view.toggle.checked);
        updateFileRow(view, file);
      }
    }
  }

  function describeSelection() {
    if (canDownload()) saveSelection(stage, [...selected]);
    const missing = missingFiles();
    const failure = downloadFailure(missing);
    if (failure) {
      message(failure, "error");
    } else if (!missing.length) {
      const nodes = missingNodes();
      if (nodes.length) message(nodeSetupMessage(nodes, nodeInstallAvailable, nodeRestartAvailable), nodes.some(({ failedChecks }) => failedChecks?.length) ? "error" : "");
      else message(selected.size ? "Selected models are ready." : "Choose the models you want to set up.");
    } else {
      const count = `${missing.length} ${missing.length === 1 ? "file" : "files"} missing`;
      const action = simulated ? "Download simulation is available in this preview."
        : downloadAvailable ? "Download the selected files or locate your own copies." : "Locate existing files or open their sources.";
      message(`${count} for your selection · ${totalSize(missing)}. ${action}`);
    }
    controls();
  }

  function setSelected(id, checked) {
    if (checked) selected.add(id);
    else selected.delete(id);
    describeSelection();
  }

  function render(initial) {
    const expanded = new Set([...cards.querySelectorAll("details[open]")].map((item) => item.dataset.pack));
    views.clear();
    cards.replaceChildren(...packs.map((pack) => {
      const card = element("article", "setup-model-pack");
      const header = element("header", "setup-model-header");
      const summary = element("div", "setup-model-summary");
      const meta = element("small", "setup-model-meta");
      summary.append(element("strong", "setup-model-name", pack.name), meta);
      const switchLabel = element("label", "switch");
      const toggle = element("input");
      toggle.type = "checkbox";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-label", `Install ${pack.name}`);
      switchLabel.append(toggle, element("span"));
      header.append(summary, switchLabel);

      const details = element("details", "setup-model-files");
      details.dataset.pack = pack.id;
      const files = pack.files;
      details.open = expanded.has(pack.id) || files.some((file) => isDownloading(file) || downloadFailed(file))
        || (initial && files.some(({ id }) => selected.has(id)));
      const list = element("ul");
      const rows = new Map(files.map((file) => [file.id, fileRow(file, setSelected)]));
      list.append(...[...rows.values()].map(({ row }) => row));
      details.append(element("summary", "", "Files and sources"), list);
      card.append(header, details);
      let nodeList, nodes;
      if (pack.nodePacks?.length) {
        nodes = element("details", "setup-model-files setup-node-section");
        nodes.dataset.pack = pack.id + "-nodes";
        nodes.open = expanded.has(nodes.dataset.pack)
          || (initial && pack.nodePacks.some(({ required, installed }) => required && !installed));
        nodeList = element("ul");
        nodes.append(element("summary", "", "ComfyUI nodes"), nodeList);
        card.append(nodes);
      }
      views.set(pack.id, { card, toggle, meta, details, rows, nodeList });

      toggle.addEventListener("change", () => {
        for (const { id } of files) {
          if (toggle.checked) selected.add(id);
          else selected.delete(id);
        }
        if (toggle.checked) {
          details.open = true;
          if (nodes && pack.nodePacks.some(({ required, installed }) => required && !installed)) nodes.open = true;
        }
        describeSelection();
      });
      return card;
    }));
    controls();
  }

  const downloading = () => packs.some(({ files }) => files.some(isDownloading));

  async function followDownload() {
    while (downloading()) {
      await new Promise((resolve) => setTimeout(resolve, simulated ? 300 : 800));
      useResponse(await api(endpoint()));
      controls();
    }
    let missing = missingFiles();
    if (!simulated && missing.length && !missing.some(downloadFailed)) {
      // The final poll can read the directory just before the worker publishes the file.
      useResponse(await api(endpoint()));
      controls();
      missing = missingFiles();
    }
    const failure = downloadFailure(missing);
    if (failure) message(failure, "error");
    else if (missing.length) message("Some selected files are still missing.");
    else if (missingNodes().length) describeSelection();
    else message(simulated ? "Simulation complete. Your selection is ready." : "Download complete. Your selection is ready.", "success");
  }

  async function load(explicit = false) {
    if (busy) return;
    busy = true;
    controls();
    message("Checking ComfyUI models and nodes…", "working");
    try {
      const data = await api(endpoint(explicit));
      useResponse(data);
      if (!selections.has(stage)) {
        const savedSelection = (canDownload() && readSelection(stage)) || data.selected;
        const savedIds = new Set(Array.isArray(savedSelection) ? savedSelection : []);
        selected = new Set(packs.flatMap(({ files }) => files.map(({ id }) => id)).filter((id) => savedIds.has(id)));
        selections.set(stage, selected);
      }
      render(!loaded);
      loaded = true;
      if (downloading()) {
        message(simulated ? "Resuming download simulation…" : "Downloading selected files…", "working");
        await followDownload();
      } else describeSelection();
    } catch (error) {
      message(error.message, "error");
    } finally {
      busy = false;
      controls();
    }
  }

  locate.addEventListener("click", () => void load(true));
  checkNodes.addEventListener("click", () => void load());
  restartNodes.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    controls();
    message("Restarting Arcshift and ComfyUI…", "working");
    try { await restart(); }
    catch (error) { message(error.message, "error"); }
    finally { busy = false; controls(); }
  });
  installNodes.addEventListener("click", async () => {
    const nodes = missingNodes().filter(canInstallNode);
    const ids = nodes.map(({ id }) => id);
    if (busy || !nodeInstallAvailable || !ids.length) return;
    busy = true;
    controls();
    message("Installing ComfyUI nodes…", "working");
    try {
      const result = await api("/api/setup/nodes", { ids }, 600_000);
      useResponse(await api(endpoint()));
      render(false);
      const outcome = nodeInstallMessage(result, nodes, nodeRestartAvailable);
      if (outcome.text) message(outcome.text, outcome.tone);
      else describeSelection();
    } catch (error) {
      message(error.message, "error");
    } finally {
      busy = false;
      controls();
    }
  });
  download.addEventListener("click", async () => {
    const files = missingFiles();
    if (busy || !canDownload() || !files.length) return;
    busy = true;
    controls();
    for (const pack of packs) {
      if (pack.files.some((file) => selected.has(file.id) && !available(file))) views.get(pack.id).details.open = true;
    }
    const action = simulated ? "Simulating download" : "Downloading selected files";
    message(`${action} · ${totalSize(files)}`, "working");
    try {
      useResponse(await api(endpoint(), { files: files.map(({ id }) => id) }));
      controls();
      await followDownload();
    } catch (error) {
      message(error.message, "error");
    } finally {
      busy = false;
      controls();
    }
  });
  next.addEventListener("click", async () => {
    if (busy || !loaded || missingFiles().length || missingNodes().length) return;
    busy = true;
    controls();
    try {
      const result = await api("/api/setup/finish", { stage, files: [...selected] });
      if (nextLabels.has(result.stage)) busy = false;
      await onAdvance(result);
      if (result.stage === "complete") clearPreviewSelections();
    } catch (error) {
      message(error.message, "error");
    } finally {
      busy = false;
      controls();
    }
  });

  async function open(nextStage) {
    if (stage === nextStage) return load();
    stage = nextStage;
    selected = selections.get(stage) || new Set();
    packs = [];
    loaded = false;
    cards.style.minHeight = `${cards.offsetHeight}px`;
    cards.replaceChildren();
    try { await load(); }
    finally { cards.style.minHeight = ""; }
  }
  function clearPreviewSelections() {
    if (!canDownload()) return;
    for (const step of nextLabels.keys()) saveSelection(step, null);
  }
  return { open, clearPreviewSelections };
}
