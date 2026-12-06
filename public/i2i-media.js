import { clipboardImage, openImage, isImageFile } from "./image-input.js";
import { processingSize } from "./mask-tools.js";
import { readDraftAsset, writeDraftAsset } from "./draft-media.js";

const $ = (selector) => document.querySelector(selector);
const png = (canvas) => new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not prepare the image.")), "image/png"));
const thumbnail = (name, version = "") => `/api/pasted-thumbnail?${new URLSearchParams({ filename: name, v: version })}`;
const pageSize = 48;

export function createI2iMedia({ api, getSettings, isActive, onChange, onBusyChange, getSharedLibraryTarget, view, saveView }) {
  let direct = null, directUrl = "", busy = false, version = 0, loadPromise;
  let library, libraryPromise, libraryNames = new Set(), folderImages = new Map();
  let entries = [], rendered = 0, selectedTile;
  const tiles = new Map();
  const grid = $("#i2i-grid"), folderSelect = $("#i2i-folder"), pasteButton = $("#i2i-paste");
  const libraryBody = $("#i2i-grid-body"), libraryHome = libraryBody.parentElement, directNotice = $("#i2i-media-error");
  const gridSize = $("#i2i-grid-size"), gridStatus = $("#i2i-grid-status"), openFolder = $("#i2i-open-folder");
  const more = Object.assign(document.createElement("button"), { type: "button", className: "text-button library-more", textContent: "Show more images" });
  const settings = () => getSettings();
  const selectedFolder = () => folderSelect.value === "*" ? "" : folderSelect.value;
  const libraryPath = (name) => name.slice((library.root || "pasted").length + 1);
  function libraryTarget() {
    if (!isActive()) return getSharedLibraryTarget();
    const profile = settings();
    if (profile?.gridEnabled) return {
      selected: profile.gridImage,
      select(name) { profile.gridImage = name; onChange(); },
    };
  }
  function error(message = "", notice = directNotice) { notice.textContent = message; notice.hidden = !message; }
  function setDirect(image) {
    direct?.bitmap.close(); if (directUrl) URL.revokeObjectURL(directUrl);
    direct = image; directUrl = image ? URL.createObjectURL(image.blob) : "";
    if (directUrl) $("#i2i-thumbnail").src = directUrl; else $("#i2i-thumbnail").removeAttribute("src");
    refresh();
  }
  async function attach(file) {
    const token = ++version; busy = true; error(); refresh();
    try {
      const image = file ? await openImage(file) : null;
      if (token !== version) { image?.bitmap.close(); return; }
      setDirect(image);
      try { await writeDraftAsset("i2i-source", file); } catch { error("Arcshift storage is unavailable. The attached image is available for this session."); }
    } catch (failure) { error(failure.message); }
    finally { if (token === version) { busy = false; refresh(); } }
  }
  function rememberView() {
    pasteButton.title = `Paste image into ${selectedFolder() || "Root"}`;
    saveView({ folder: folderSelect.value, columns: gridSize.valueAsNumber });
  }
  function resizeGrid() {
    const columns = gridSize.valueAsNumber;
    const label = `${columns} columns`;
    grid.style.setProperty("--library-columns", columns);
    gridSize.setAttribute("aria-valuetext", label);
    $("#i2i-grid-size-value").textContent = label;
  }
  function gridMessage(message) {
    const hint = Object.assign(document.createElement("p"), { className: "library-empty", textContent: message });
    grid.replaceChildren(hint);
  }
  async function loadLibrary(force = false) {
    const target = libraryTarget();
    if (!target) return;
    if (libraryPromise) {
      await libraryPromise;
      if (!force && (!target.selected || libraryNames.has(target.selected))) return;
      return loadLibrary(force);
    }
    error("", target.notice);
    refresh();
    $("#i2i-refresh").disabled = true;
    grid.setAttribute("aria-busy", "true");
    if (!library) gridMessage("Loading images…");
    libraryPromise = (async () => {
      try {
        const query = new URLSearchParams();
        if (force) query.set("refresh", "1");
        if (target.selected) query.set("selected", target.selected);
        const catalog = await api(`/api/pasted-images?${query}`);
        const selected = library ? folderSelect.value : view?.folder;
        library = catalog;
        libraryNames = new Set(library.images);
        if (library.selection) libraryNames.add(library.selection);
        folderImages = new Map();
        for (const name of library.images) {
          const path = libraryPath(name);
          const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
          if (!folderImages.has(folder)) folderImages.set(folder, []);
          folderImages.get(folder).push(name);
        }
        const folders = (library.folders || []).filter(Boolean);
        folderSelect.replaceChildren(new Option("All folders", "*"), new Option("Root", ""), ...folders.map((folder) => new Option(folder, folder)));
        folderSelect.value = selected === "" || folders.includes(selected) ? selected : "*";
        rememberView();
        renderGrid();
      } catch (failure) {
        error(failure.message, target.notice);
        if (!library) gridMessage("Refresh to retry loading the library.");
      } finally {
        libraryPromise = null;
        grid.removeAttribute("aria-busy");
        $("#i2i-refresh").disabled = false;
      }
    })();
    return libraryPromise;
  }
  function appendTiles() {
    const fragment = document.createDocumentFragment();
    for (const name of entries.slice(rendered, rendered + pageSize)) {
      const path = libraryPath(name);
      const button = Object.assign(document.createElement("button"), { type: "button", className: "pasted-tile", title: path });
      button.dataset.image = name;
      button.setAttribute("aria-label", `Use ${path}`);
      button.setAttribute("aria-pressed", "false");
      const image = Object.assign(document.createElement("img"), { loading: "lazy", decoding: "async", alt: "", src: thumbnail(name, library.versions?.[name]) });
      const label = Object.assign(document.createElement("span"), { textContent: path.split("/").pop() });
      button.append(image, label);
      tiles.set(name, button);
      fragment.append(button);
    }
    rendered = Math.min(entries.length, rendered + pageSize);
    const focused = document.activeElement === more;
    const firstNewTile = fragment.firstElementChild;
    if (more.parentElement === grid) more.before(fragment); else grid.append(fragment);
    if (rendered < entries.length) grid.append(more); else more.remove();
    if (focused) firstNewTile?.focus({ preventScroll: true });
    markSelection();
  }
  function renderGrid() {
    if (!library) return;
    entries = folderSelect.value === "*" ? library.images : folderImages.get(folderSelect.value) || [];
    rendered = 0;
    tiles.clear();
    selectedTile = undefined;
    grid.replaceChildren();
    if (entries.length) appendTiles();
    else {
      gridMessage("Drop or paste an image into this folder.");
      markSelection();
    }
  }
  function markSelection() {
    if (!library) return;
    const active = libraryTarget()?.selected;
    const previous = library.selection && library.selection === active ? active : "";
    const source = previous ? ` · Selected: ${previous.split("/").at(-1)}` : "";
    gridStatus.textContent = `${entries.length} ${entries.length === 1 ? "image" : "images"}${source}`;
    gridStatus.title = previous;
    const next = tiles.get(active);
    if (selectedTile !== next) {
      selectedTile?.setAttribute("aria-pressed", "false");
      next?.setAttribute("aria-pressed", "true");
      selectedTile = next;
    }
  }
  function refresh() {
    const target = libraryTarget();
    const host = target?.host ?? libraryHome;
    if (libraryBody.parentElement !== host) host.append(libraryBody);
    libraryHome.hidden = !target || host !== libraryHome;
    libraryBody.hidden = !target;
    $("#i2i-direct").hidden = !isActive() || !!target;
    $("#i2i-remove").hidden = !!target || !direct;
    $("#i2i-thumbnail").hidden = !direct; $("#i2i-placeholder").hidden = !!direct;
    $("#i2i-source-name").textContent = direct ? `${direct.bitmap.width} × ${direct.bitmap.height}` : "";
    markSelection();
    $("#i2i-pick").disabled = busy; $("#i2i-remove").disabled = busy; pasteButton.disabled = busy;
    onBusyChange();
  }
  async function saveToLibrary(readImage) {
    const target = libraryTarget();
    if (busy || !target) return;
    const folder = selectedFolder();
    busy = true; error("", target.notice); refresh();
    let image;
    try {
      image = await openImage(await readImage());
      const canvas = Object.assign(document.createElement("canvas"), { width: image.bitmap.width, height: image.bitmap.height });
      canvas.getContext("2d").drawImage(image.bitmap, 0, 0);
      const response = await fetch(`/api/pasted-images?${new URLSearchParams({ folder })}`, { method: "POST", headers: { "Content-Type": "image/png" }, body: await png(canvas), signal: AbortSignal.timeout(90_000) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Could not save the library image.");
      await target.select(result.filename);
      await loadLibrary(true);
    } catch (failure) { error(failure.message, target.notice); }
    finally { image?.bitmap.close(); busy = false; refresh(); }
  }
  function receive(file) { return libraryTarget() ? saveToLibrary(() => file) : attach(file); }
  $("#i2i-pick").addEventListener("click", () => $("#i2i-file").click());
  $("#i2i-file").addEventListener("change", (event) => { if (event.target.files[0]) attach(event.target.files[0]); event.target.value = ""; });
  $("#i2i-remove").addEventListener("click", () => attach(null));
  pasteButton.addEventListener("click", () => saveToLibrary(clipboardImage));
  $("#i2i-refresh").addEventListener("click", () => loadLibrary(true));
  folderSelect.addEventListener("change", () => {
    rememberView();
    renderGrid();
  });
  const initialColumns = view?.columns;
  if (Number.isInteger(initialColumns) && initialColumns >= Number(gridSize.min) && initialColumns <= Number(gridSize.max)) gridSize.value = initialColumns;
  resizeGrid();
  gridSize.addEventListener("input", resizeGrid);
  gridSize.addEventListener("change", rememberView);
  openFolder.addEventListener("click", async () => {
    const target = libraryTarget();
    if (!target) return;
    openFolder.disabled = true;
    error("", target.notice);
    try { await api("/api/pasted-images/open-folder", { folder: selectedFolder() }); }
    catch (failure) { error(failure.message, target.notice); }
    finally { openFolder.disabled = false; }
  });
  more.addEventListener("click", appendTiles);
  grid.addEventListener("click", async (event) => {
    const tile = event.target.closest(".pasted-tile");
    const target = libraryTarget();
    if (busy || !tile || !target) return;
    error("", target.notice);
    await target.select(tile.dataset.image);
    refresh();
  });
  for (const id of ["#i2i-pick", "#i2i-grid"]) {
    $(id).addEventListener("dragover", (event) => { event.preventDefault(); event.currentTarget.classList.add("drag-over"); });
    $(id).addEventListener("dragleave", (event) => event.currentTarget.classList.remove("drag-over"));
    $(id).addEventListener("drop", (event) => { event.preventDefault(); event.currentTarget.classList.remove("drag-over"); if (event.dataTransfer.files[0]) receive(event.dataTransfer.files[0]); });
  }
  document.addEventListener("paste", (event) => {
    const acceptsPaste = isActive() ? settings() : libraryTarget();
    if (!acceptsPaste || event.defaultPrevented || document.querySelector("dialog[open]")) return;
    const file = [...event.clipboardData.files].find(isImageFile);
    if (file) { event.preventDefault(); receive(file); }
  });
  return {
    refresh, loadLibrary, isBusy: () => busy,
    hasSource: () => settings()?.gridEnabled ? libraryNames.has(settings()?.gridImage) : !!direct,
    async load() {
      if (settings()?.gridEnabled) {
        const selected = settings().gridImage;
        if (!library || (selected && !libraryNames.has(selected))) await loadLibrary();
      } else {
        loadPromise ||= (async () => {
          const token = version;
          try {
            const file = await readDraftAsset("i2i-source");
            if (file) { const image = await openImage(file); if (token === version) setDirect(image); else image.bitmap.close(); }
          } catch { error("Could not restore the attached image. Attach it again."); }
        })();
        await loadPromise;
      }
      refresh();
    },
    async prepare(snapshot) {
      if (snapshot.gridEnabled) {
        if (!libraryNames.has(snapshot.gridImage)) throw new Error("Select an image from the library.");
        return { source: snapshot.gridImage };
      }
      if (!direct || busy) throw new Error("Attach a source image first.");
      const size = processingSize(direct.bitmap.width, direct.bitmap.height, 16);
      const canvas = Object.assign(document.createElement("canvas"), size);
      canvas.getContext("2d").drawImage(direct.bitmap, 0, 0, canvas.width, canvas.height);
      const response = await fetch("/api/upload?panel=i2i", { method: "POST", headers: { "Content-Type": "image/png" }, body: await png(canvas), signal: AbortSignal.timeout(90_000) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Could not upload the source image.");
      return { source: result.name };
    },
  };
}
