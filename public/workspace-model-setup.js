import { canInstallNode, downloadFailed, downloadFailure, fileRow, isDownloading, needsNodeRestart, nodeInstallMessage, nodePackRows, nodeSetupMessage, updateFileRow } from "./onboarding-models.js";

export async function openWorkspaceModelSetup({ api, getSetup, refresh, installAvailable, restartAvailable, restart }) {
  let setup = getSetup();
  const dialog = document.querySelector("#workspace-model-recovery");
  if (!setup || dialog.open) return;
  const title = document.querySelector("#model-recovery-title");
  const description = document.querySelector("#model-recovery-description");
  const list = document.querySelector("#model-recovery-files");
  const nodeList = document.querySelector("#model-recovery-nodes");
  const install = document.querySelector("#model-recovery-install");
  const restartNodes = document.querySelector("#model-recovery-restart");
  const status = document.querySelector("#model-recovery-status");
  const download = document.querySelector("#model-recovery-download");
  const check = document.querySelector("#model-recovery-check");
  const endpoint = () => `/api/setup/image-models?stage=${setup.stage}`;
  const selected = new Set(), views = new Map();
  let files = [], nodes = [], busy = false, simulated = false, downloadAvailable = false, active = true;

  function message(value, tone = "") {
    status.hidden = !value;
    status.textContent = value;
    status.dataset.tone = tone;
  }

  const relevantFiles = () => files.filter(({ id }) => selected.has(id));
  const missingSelection = () => relevantFiles().filter(({ installed }) => !installed);
  const canDownload = () => simulated || downloadAvailable;

  function controls() {
    const missing = missingSelection();
    check.disabled = busy;
    install.hidden = !installAvailable() || !nodes.some(canInstallNode);
    restartNodes.hidden = !restartAvailable() || !nodes.some(needsNodeRestart);
    install.disabled = restartNodes.disabled = busy;
    download.hidden = !files.length || !canDownload();
    download.disabled = busy || !missing.length;
    download.textContent = simulated ? "Simulate download" : missing.some(downloadFailed) ? "Retry download" : "Download selected";
    for (const file of files) {
      const { toggle } = views.get(file.id);
      toggle.disabled = busy || file.installed;
      toggle.checked = file.installed || selected.has(file.id);
    }
  }

  function render(data) {
    simulated = data?.simulated === true;
    downloadAvailable = data?.downloadAvailable === true;
    const pack = data?.packs.find(({ id }) => id === setup.packId);
    files = (pack?.files || []).filter(({ id }) => setup.fileIds?.includes(id));
    nodes = (setup.nodePacks || []).filter(({ installed }) => !installed);
    nodeList.replaceChildren(...nodePackRows(nodes));
    description.textContent = nodes.length ? nodeSetupMessage(nodes, installAvailable(), restartAvailable())
      : simulated
      ? "Select the files to simulate installing, or check for existing files."
      : downloadAvailable ? "Download selected files or put your own copies in the folders shown."
        : "Open each source and put the downloaded file in the folder shown. Then check again.";
    for (const [id, view] of views) {
      if (files.some((file) => file.id === id)) continue;
      view.row.remove();
      views.delete(id);
      selected.delete(id);
    }
    for (const file of files) {
      if (!views.has(file.id)) {
        const view = fileRow(file, canDownload() ? (id, checked) => {
          if (checked) selected.add(id);
          else selected.delete(id);
          controls();
        } : null);
        views.set(file.id, view);
        selected.add(file.id);
        list.append(view.row);
      }
      updateFileRow(views.get(file.id), file, true);
    }
    controls();
  }

  async function load(locate = false) {
    const data = setup.stage && setup.packId && setup.fileIds?.length
      ? await api(endpoint() + (locate ? "&locate=1" : "")) : null;
    if (active) render(data);
  }

  async function checkWorkspace() {
    await refresh();
    if (!active) return;
    const current = getSetup();
    if (current === null) return dialog.close();
    if (!current) throw new Error("ComfyUI is unavailable. Reconnect and check again.");
    setup = current;
    await load();
    if (active) message(nodes.length ? "" : "Some files are still needed for this workflow.");
  }

  async function run(action, progressMessage) {
    if (busy) return;
    busy = true;
    controls();
    message(progressMessage, "working");
    try { await action(); }
    catch (error) { if (active) message(error.message, "error"); }
    finally {
      busy = false;
      if (active) controls();
    }
  }

  async function followDownload() {
    while (active && relevantFiles().some(isDownloading)) {
      await new Promise((resolve) => setTimeout(resolve, simulated ? 300 : 800));
      if (active) await load();
    }
    if (!active) return;
    const failure = downloadFailure(relevantFiles());
    if (failure) message(failure, "error");
    else await checkWorkspace();
  }

  dialog.addEventListener("close", () => { active = false; }, { once: true });
  check.onclick = () => void run(async () => {
    await load(true);
    if (active) await checkWorkspace();
  }, "Checking ComfyUI requirements…");
  install.onclick = () => void run(async () => {
    const requested = nodes.filter(canInstallNode);
    const result = await api("/api/setup/nodes", { ids: requested.map(({ id }) => id) }, 600_000);
    if (!active) return;
    await checkWorkspace();
    if (!active || !dialog.open) return;
    const outcome = nodeInstallMessage(result, requested, restartAvailable());
    if (outcome.text) message(outcome.text, outcome.tone);
  }, "Installing ComfyUI nodes…");
  restartNodes.onclick = () => void run(restart, "Restarting Arcshift and ComfyUI…");
  download.onclick = () => void run(async () => {
    const missing = missingSelection();
    const data = await api(endpoint(), { files: missing.map(({ id }) => id) });
    if (!active) return;
    render(data);
    await followDownload();
  }, simulated ? "Simulating download…" : "Downloading selected files…");
  title.textContent = `Set up ${setup.name}`;
  description.textContent = "Checking ComfyUI requirements…";
  list.replaceChildren();
  nodeList.replaceChildren();
  install.hidden = download.hidden = restartNodes.hidden = true;
  dialog.showModal();
  await run(async () => {
    await load();
    if (!active) return;
    if (canDownload() && relevantFiles().some(isDownloading)) {
      message(simulated ? "Simulating download…" : "Downloading selected files…", "working");
      await followDownload();
    } else {
      const failure = downloadFailure(relevantFiles());
      message(failure, failure ? "error" : "");
    }
  }, "Checking ComfyUI requirements…");
}
