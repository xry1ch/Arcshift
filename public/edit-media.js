import { boundedImageSize, processingSize, growAlpha, maskRegion, maskSignature } from "./mask-tools.js";
import { clipboardImage, openImage, isImageFile } from "./image-input.js";
import { readDraftAsset, writeDraftAsset } from "./draft-media.js";

const $ = (selector) => document.querySelector(selector);
const canvas = (width, height) => Object.assign(document.createElement("canvas"), { width, height });
const png = (image) => new Promise((resolve, reject) => image.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not prepare the image.")), "image/png"));

export function createEditMedia({ api, getSettings, getCatalog, isEdit, isMaskWorkspace = isEdit, isQwen = () => false, onBusyChange, onSourceChange = () => {} }) {
  const images = { source: null, reference: null };
  const inputVersions = { source: 0, reference: 0 }, loading = new Set();
  let mask = null, pendingSelection = null, draft = null, base = null, tint = null, effectiveCache = null;
  let maskKey = null, draftKey = null, acceptFrameMask;
  let loaded = false, loadPromise, busy = false, task = null, taskVersion = 0;
  let stopped = false;
  let tool = "brush", drag = null, space = false, pointer = null;
  const view = { scale: 1, x: 0, y: 0 };
  const dialog = $("#mask-dialog"), display = $("#mask-canvas"), cursor = $("#mask-brush-cursor"), viewport = $("#mask-viewport");
  const thumbnail = $("#mask-thumbnail"), thumbnailTint = canvas(thumbnail.width, thumbnail.height);
  let thumbnailSource, thumbnailSelection;
  const values = () => getSettings() || { processingMP: 2, maskMargin: 8, maskFeather: 8 };
  const usableMask = (settings, source = images.source) => mask && (!settings.maskAuto || maskKey === maskSignature(settings, source?.id)) ? mask : null;
  function error(message = "", maskError = false) {
    const notice = (maskError && $("#mask-error")) || $("#media-error");
    notice.textContent = message; notice.hidden = !message;
  }
  async function persist(key, value) {
    try { await writeDraftAsset(key, value); } catch { error("Arcshift storage is unavailable. These images will remain available for this session.", key.startsWith("mask")); }
  }
  function workingCanvas(image, size) {
    const key = `${size.width},${size.height}`;
    if (image.canvasKey !== key) {
      image.canvas = canvas(size.width, size.height); image.canvasKey = key;
      const ctx = image.canvas.getContext("2d"); ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image.bitmap, 0, 0, size.width, size.height);
    }
    return image.canvas;
  }
  function working(image, megapixels) {
    return workingCanvas(image, processingSize(image.bitmap.width, image.bitmap.height, megapixels));
  }
  function qwenWorking(image) {
    return workingCanvas(image, boundedImageSize(image.bitmap.width, image.bitmap.height, 3072, 2048));
  }
  async function upload(image, { mask = false, qwen = false } = {}) {
    const endpoint = qwen ? "/api/post-upload?kind=image&panel=edit" : mask ? "/api/upload" : "/api/upload?panel=edit";
    const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "image/png" }, body: await png(image), signal: AbortSignal.timeout(90_000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not upload the image.");
    return result;
  }
  function alphaOf(image) {
    const data = image.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, image.width, image.height).data;
    return Uint8ClampedArray.from({ length: image.width * image.height }, (_, i) => data[i * 4 + 3]);
  }
  function effective(raw, width, height, settings) {
    const margin = Number(settings.maskMargin), feather = Number(settings.maskFeather);
    if (![margin, feather].every((v) => Number.isInteger(v) && v >= 0 && v <= 64)) throw new Error("Mask margin and feather must be between 0 and 64.");
    const key = `${width},${height},${margin},${feather}`;
    if (effectiveCache?.raw === raw && effectiveCache.key === key) return effectiveCache;
    const scaled = canvas(width, height); scaled.getContext("2d").drawImage(raw, 0, 0, width, height);
    const alpha = growAlpha(alphaOf(scaled), width, height, margin);
    const pixels = scaled.getContext("2d").createImageData(width, height);
    for (let i = 0; i < alpha.length; i++) pixels.data.set([255, 255, 255, alpha[i]], i * 4);
    scaled.getContext("2d").putImageData(pixels, 0, 0);
    const result = canvas(width, height), ctx = result.getContext("2d");
    if (feather) ctx.filter = `blur(${feather}px)`;
    ctx.drawImage(scaled, 0, 0);
    effectiveCache = { raw, key, canvas: result, region: maskRegion(alphaOf(result), width, height) };
    return effectiveCache;
  }
  function paintTint(target, selection, x = 0, y = 0, width = target.width, height = target.height) {
    const ctx = target.getContext("2d");
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(selection, x, y, width, height);
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = "rgba(20, 200, 230, 0.5)";
    ctx.fillRect(0, 0, target.width, target.height);
  }
  function renderMaskThumbnail(source, selection) {
    if (source === thumbnailSource && selection === thumbnailSelection) return;
    thumbnailSource = source;
    thumbnailSelection = selection;
    thumbnail.hidden = !source;
    if (!source) return;
    const { width, height } = thumbnail;
    const scale = Math.min(width / source.width, height / source.height);
    const w = source.width * scale, h = source.height * scale;
    const x = (width - w) / 2, y = (height - h) / 2;
    const ctx = thumbnail.getContext("2d");
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(source, x, y, w, h);
    if (selection) {
      paintTint(thumbnailTint, selection, x, y, w, h);
      ctx.drawImage(thumbnailTint, 0, 0);
    }
  }
  function refresh() {
    const settings = values();
    if (mask && maskKey === null && getSettings()) maskKey = maskSignature(settings, images.source?.id);
    for (const kind of ["source", "reference"]) {
      $(`#${kind}-pick`).setAttribute("aria-busy", loading.has(kind));
      $(`#${kind}-thumbnail`).hidden = !images[kind]; $(`#${kind}-placeholder`).hidden = !!images[kind]; $(`#${kind}-remove`).hidden = !images[kind];
    }
    $("#source-paste").disabled = loading.has("source");
    $("#reference-indicator").textContent = images.reference ? "Added" : "Optional";
    $("#mask-body").hidden = !settings.maskEnabled;
    $("#mask-edit").disabled = !images.source || busy || loading.has("source");
    $("#mask-edit-label").textContent = pendingSelection ? "Review mask" : "Edit mask";
    $("#mask-auto").disabled = !settings.maskEnabled || busy;
    $("#mask-auto").title = "Create a mask automatically when generating or opening Edit mask.";
    $("#mask-target").disabled = !settings.maskEnabled || !settings.maskAuto;
    const selection = pendingSelection?.canvas || usableMask(settings);
    $("#mask-summary").textContent = !images.source ? "Add a source image" : selection ? "Selection ready to preview" : "No selection";
    if (settings.maskEnabled) renderMaskThumbnail(images.source?.bitmap, selection);
    $("#processing-dimensions").textContent = "";
    if (images.source) {
      try {
        const size = processingSize(images.source.bitmap.width, images.source.bitmap.height, settings.processingMP);
        $("#processing-dimensions").textContent = `${images.source.bitmap.width} × ${images.source.bitmap.height} → ${size.width} × ${size.height}`;
      } catch (failure) { $("#processing-dimensions").textContent = failure.message; }
    }
    if (pendingSelection && isMaskWorkspace() && !document.querySelector("dialog[open]")) {
      const selection = pendingSelection; pendingSelection = null; openMask(selection.canvas, selection.key);
    }
    onBusyChange();
  }
  async function cancelTask() {
    const current = task;
    taskVersion++;
    if (current) await api("/api/cancel", { id: current.id });
    task = null; busy = false;
    await persist("maskTask", null);
    $("#mask-status").textContent = ""; $("#mask-cancel").hidden = true;
    refresh();
  }
  async function setImage(kind, file, transfer = false, validateForKlein = true) {
    await load();
    const version = ++inputVersions[kind];
    let image, adopted = false;
    error(); loading.add(kind); refresh();
    try {
      const input = typeof file === "function" ? await file() : file;
      if (version !== inputVersions[kind]) return;
      image = input ? { ...await openImage(input), name: input.name || "Pasted image", id: crypto.randomUUID() } : null;
      if (version !== inputVersions[kind]) return;
      if (image && validateForKlein) processingSize(image.bitmap.width, image.bitmap.height, 2);
      if (kind === "source") {
        await cancelTask();
        if (version !== inputVersions[kind]) return;
        error("", true);
        mask = null; maskKey = null; pendingSelection = null; effectiveCache = null;
        if (dialog.open) dialog.close();
      }
      if (version !== inputVersions[kind]) return;
      if (images[kind]?.url) URL.revokeObjectURL(images[kind].url);
      images[kind]?.bitmap.close();
      images[kind] = image;
      adopted = true;
      if (image) { image.url = URL.createObjectURL(image.blob); $(`#${kind}-thumbnail`).src = image.url; }
      else $(`#${kind}-thumbnail`).removeAttribute("src");
      if (kind === "reference" && image) $("#reference-input").open = true;
      const saved = persist(kind, image ? { blob: image.blob, name: image.name, id: image.id } : null);
      if (kind === "source") {
        onSourceChange(image);
        await Promise.all([saved, persist("mask", null)]);
      } else await saved;
    } catch (failure) {
      const message = failure.message || "Could not load this image.";
      if (version === inputVersions[kind]) error(message);
      if (transfer) throw new Error(message);
    }
    finally {
      if (!adopted) image?.bitmap.close();
      if (version === inputVersions[kind]) { loading.delete(kind); refresh(); }
    }
    return adopted && version === inputVersions[kind];
  }
  async function load() {
    if (loaded) return;
    return loadPromise ||= (async () => {
      try {
        for (const kind of ["source", "reference"]) {
          const saved = await readDraftAsset(kind);
          if (!saved?.blob) continue;
          images[kind] = { ...saved, bitmap: await createImageBitmap(saved.blob), url: URL.createObjectURL(saved.blob) };
          $(`#${kind}-thumbnail`).src = images[kind].url;
          if (kind === "reference") $("#reference-input").open = true;
        }
        const savedMask = await readDraftAsset("mask");
        if (savedMask?.blob && images.source && savedMask.source === images.source.id) {
          const bitmap = await createImageBitmap(savedMask.blob);
          mask = canvas(bitmap.width, bitmap.height); mask.getContext("2d").drawImage(bitmap, 0, 0); bitmap.close();
          maskKey = savedMask.key || null;
        }
        const savedTask = await readDraftAsset("maskTask");
        if (!stopped && savedTask?.id && savedTask.source === images.source?.id) {
          task = savedTask; busy = true; $("#mask-cancel").hidden = false;
          finishSelection(savedTask, ++taskVersion).catch((failure) => error(failure.message, true));
        } else if (savedTask) await persist("maskTask", null);
      } catch (failure) { error("Could not restore saved images. Upload them again."); }
      loaded = true; onSourceChange(images.source); refresh();
    })();
  }
  function setSource(file, { validateForKlein = true } = {}) {
    return setImage("source", file, true, validateForKlein);
  }
  function draw(withEdges = true) {
    if (!draft || !base) return;
    const shown = withEdges && !acceptFrameMask ? effective(draft, base.width, base.height, values()).canvas : draft;
    paintTint(tint, shown);
    const ctx = display.getContext("2d"); ctx.clearRect(0, 0, display.width, display.height); ctx.drawImage(base, 0, 0); ctx.drawImage(tint, 0, 0);
  }
  function updateBrushCursor() {
    const r = display.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
    const visible = dialog.open && pointer && pointer.type !== "touch" && tool !== "pan" && !space && !drag?.pan
      && pointer.x >= Math.max(r.left, bounds.left) && pointer.x < Math.min(r.right, bounds.right)
      && pointer.y >= Math.max(r.top, bounds.top) && pointer.y < Math.min(r.bottom, bounds.bottom);
    cursor.hidden = !visible;
    if (!visible) return;
    const diameter = Number($("#mask-brush").value) * r.width / display.width;
    Object.assign(cursor.style, { left: `${pointer.x - bounds.left}px`, top: `${pointer.y - bounds.top}px`, width: `${diameter}px`, height: `${diameter}px` });
    cursor.dataset.tool = tool;
  }
  function trackPointer(event) {
    pointer = { x: event.clientX, y: event.clientY, type: event.pointerType };
    updateBrushCursor();
  }
  function moveView() {
    const maxX = Math.max(0, (display.offsetWidth * view.scale - viewport.clientWidth) / 2);
    const maxY = Math.max(0, (display.offsetHeight * view.scale - viewport.clientHeight) / 2);
    view.x = Math.max(-maxX, Math.min(maxX, view.x)); view.y = Math.max(-maxY, Math.min(maxY, view.y));
    display.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    $("#mask-zoom").textContent = `${Math.round(view.scale * 100)}%`;
    $("#mask-zoom-out").disabled = view.scale <= 1; $("#mask-zoom-in").disabled = view.scale >= 8;
    display.style.cursor = tool === "pan" || space ? "grab" : "crosshair";
    updateBrushCursor();
  }
  function zoom(factor, event) {
    const next = Math.max(1, Math.min(8, view.scale * factor));
    const r = viewport.getBoundingClientRect(), x = event ? event.clientX - r.left - r.width / 2 : 0, y = event ? event.clientY - r.top - r.height / 2 : 0;
    view.x = x - (x - view.x) * next / view.scale; view.y = y - (y - view.y) * next / view.scale; view.scale = next; moveView();
  }
  function fit() { view.scale = 1; view.x = 0; view.y = 0; moveView(); }
  function openMask(selection = usableMask(values()), key = maskSignature(values(), images.source?.id), frame) {
    try {
      if (!images.source && !frame) throw new Error("Add a source image first.");
      base = frame || (isQwen() ? qwenWorking(images.source) : working(images.source, values().processingMP));
      draft = canvas(base.width, base.height); tint = canvas(base.width, base.height);
      draftKey = key;
      if (selection) draft.getContext("2d").drawImage(selection, 0, 0, base.width, base.height);
      display.width = base.width; display.height = base.height; effectiveCache = null;
      dialog.style.setProperty("--mask-aspect", base.width / base.height);
      $("#mask-editor-dimensions").textContent = `${base.width} × ${base.height} px`;
      dialog.showModal(); fit(); draw(); display.focus();
    } catch (failure) {
      if (frame) { acceptFrameMask = null; throw failure; }
      error(failure.message, true);
    }
  }
  function point(event) {
    const r = display.getBoundingClientRect();
    return { x: Math.max(0, Math.min(display.width, (event.clientX - r.left) * display.width / r.width)), y: Math.max(0, Math.min(display.height, (event.clientY - r.top) * display.height / r.height)) };
  }
  function stroke(from, to) {
    const ctx = draft.getContext("2d"), radius = Number($("#mask-brush").value) / 2;
    ctx.globalCompositeOperation = tool === "eraser" ? "destination-out" : "source-over";
    ctx.strokeStyle = ctx.fillStyle = "white"; ctx.lineWidth = radius * 2; ctx.lineCap = ctx.lineJoin = "round";
    ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(to.x, to.y); ctx.stroke();
    ctx.beginPath(); ctx.arc(to.x, to.y, radius, 0, Math.PI * 2); ctx.fill(); effectiveCache = null; draw(false);
  }
  display.addEventListener("pointerdown", (event) => {
    if (![0, 1].includes(event.button)) return;
    event.preventDefault(); display.focus(); display.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, pan: tool === "pan" || space || event.button === 1, clientX: event.clientX, clientY: event.clientY, point: point(event) };
    trackPointer(event);
    if (!drag.pan) stroke(drag.point, drag.point);
  });
  display.addEventListener("pointerenter", trackPointer);
  display.addEventListener("pointerleave", () => { pointer = null; updateBrushCursor(); });
  display.addEventListener("pointermove", (event) => {
    trackPointer(event);
    if (!drag || drag.id !== event.pointerId) return;
    if (drag.pan) { view.x += event.clientX - drag.clientX; view.y += event.clientY - drag.clientY; moveView(); }
    else { const next = point(event); stroke(drag.point, next); drag.point = next; }
    drag.clientX = event.clientX; drag.clientY = event.clientY;
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) display.addEventListener(name, () => {
    if (drag) { drag = null; draw(); }
    if (name === "pointercancel") pointer = null;
    updateBrushCursor();
  });
  $("#mask-brush").addEventListener("input", (event) => {
    $("#mask-brush-size").textContent = `${event.target.value} px`;
    updateBrushCursor();
  });
  viewport.addEventListener("wheel", (event) => { event.preventDefault(); zoom(Math.exp(-event.deltaY * 0.002), event); }, { passive: false });
  dialog.addEventListener("keydown", (event) => {
    if (event.code === "Space" && event.target === display) { event.preventDefault(); space = true; moveView(); }
    if (["+", "="].includes(event.key)) { event.preventDefault(); zoom(1.25); }
    if (["-", "_"].includes(event.key)) { event.preventDefault(); zoom(0.8); }
    if (event.key === "0") fit();
  });
  dialog.addEventListener("keyup", (event) => { if (event.code === "Space") { space = false; moveView(); } });
  dialog.addEventListener("close", () => { acceptFrameMask = null; draft = null; base = null; tint = null; drag = null; space = false; pointer = null; cursor.hidden = true; effectiveCache = null; $("#mask-status").textContent = ""; });
  for (const button of document.querySelectorAll("[data-mask-tool]")) button.addEventListener("click", () => {
    tool = button.dataset.maskTool;
    for (const item of document.querySelectorAll("[data-mask-tool]")) item.setAttribute("aria-pressed", item === button);
    moveView();
  });
  $("#mask-zoom-in").addEventListener("click", () => zoom(1.25)); $("#mask-zoom-out").addEventListener("click", () => zoom(0.8)); $("#mask-fit").addEventListener("click", fit);
  $("#mask-clear").addEventListener("click", () => { draft.getContext("2d").clearRect(0, 0, draft.width, draft.height); effectiveCache = null; draw(); });
  $("#mask-invert").addEventListener("click", () => {
    const ctx = draft.getContext("2d"), data = ctx.getImageData(0, 0, draft.width, draft.height);
    for (let i = 0; i < data.data.length; i += 4) { const alpha = 255 - data.data[i + 3]; data.data.set([255, 255, 255, alpha], i); }
    ctx.putImageData(data, 0, 0); effectiveCache = null; draw();
  });
  $("#mask-use").addEventListener("click", async () => {
    const saved = canvas(draft.width, draft.height); saved.getContext("2d").drawImage(draft, 0, 0);
    const key = draftKey;
    dialog.close();
    const selection = alphaOf(saved).some((value) => value) ? saved : null;
    if (acceptFrameMask) return acceptFrameMask(selection);
    await saveMask(selection, key);
    refresh();
  });
  $("#mask-edit").addEventListener("click", async () => {
    error("", true);
    try {
      const selected = pendingSelection; pendingSelection = null;
      if (selected) openMask(selected.canvas, selected.key);
      else if (values().maskAuto && !usableMask(values())) await createMask({ ...values() }, images.source, true);
      else openMask();
    } catch (failure) { error(failure.message, true); }
  });
  $("#mask-cancel").addEventListener("click", () => cancelTask().catch((failure) => error(failure.message, true)));
  async function saveMask(selection, key, sourceId = images.source?.id) {
    if (!images.source || images.source.id !== sourceId) throw new Error("Mask selection was canceled.");
    mask = selection; maskKey = key; effectiveCache = null;
    await persist("mask", mask ? { source: sourceId, key, blob: await png(mask) } : null);
  }
  async function finishSelection(current, version) {
    const selection = await watchMask(current, version);
    if (version !== taskVersion || images.source?.id !== current.source) throw new Error("Mask selection was canceled.");
    const key = current.key || maskSignature(values(), current.source);
    if (current.review !== false) pendingSelection = { canvas: selection, key };
    else {
      if (!alphaOf(selection).some((value) => value)) throw new Error("No matching area was found. Change the description or turn Auto mask off to paint a mask.");
      await saveMask(selection, key, current.source);
    }
    refresh();
    return selection;
  }
  async function watchMask(current, version) {
    try {
      while (version === taskVersion) {
        let state;
        try { state = await api(`/api/jobs/${encodeURIComponent(current.id)}`); }
        catch (failure) {
          if (version !== taskVersion) break;
          if (failure.status >= 400 && failure.status < 500) throw failure;
          $("#mask-status").textContent = "Connection lost. Retrying…";
          await new Promise((resolve) => setTimeout(resolve, 1500)); continue;
        }
        if (state.status === "mask-ready") {
          const response = await fetch(state.images[0].url); if (!response.ok) throw new Error("Could not load the selection.");
          const bitmap = await createImageBitmap(await response.blob());
          const selection = canvas(current.width, current.height), ctx = selection.getContext("2d"); ctx.drawImage(bitmap, 0, 0, current.width, current.height); bitmap.close();
          const data = ctx.getImageData(0, 0, current.width, current.height);
          for (let i = 0; i < data.data.length; i += 4) { const alpha = data.data[i]; data.data.set([255, 255, 255, alpha], i); }
          ctx.putImageData(data, 0, 0);
          if (version !== taskVersion || current.source !== images.source?.id) throw new Error("Mask selection was canceled.");
          return selection;
        }
        if (["failed", "missing", "discarded", "canceled"].includes(state.status)) throw new Error(state.error || "Selection was canceled or is no longer available.");
        $("#mask-status").textContent = state.status === "queued" ? `Queued · position ${state.position}` : "Selecting with SAM…";
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      throw new Error("Mask selection was canceled.");
    }
    finally {
      if (version === taskVersion) {
        await persist("maskTask", null);
        if (version === taskVersion) { task = null; busy = false; $("#mask-cancel").hidden = true; $("#mask-status").textContent = pendingSelection ? "Selection ready" : ""; refresh(); }
      }
    }
  }
  async function createMask(snapshot, source, review, qwen = isQwen()) {
    if (!source) throw new Error("Add a source image first.");
    if (busy) throw new Error("A mask is already being prepared.");
    if (!snapshot.maskTarget?.trim()) throw new Error("Describe what to select.");
    const catalog = getCatalog();
    if (!catalog?.maskModels?.length || !catalog.nodes.includes("SAM3_Detect")) throw new Error("Automatic masking requires a SAM3 model. Choose one in Advanced, or turn Auto mask off to paint a mask.");
    const version = ++taskVersion;
    busy = true; error("", true); refresh(); $("#mask-status").textContent = "Preparing selection…";
    try {
      const input = qwen ? { bitmap: qwenWorking(source) } : source;
      const image = working(input, snapshot.processingMP), asset = await upload(image);
      if (version !== taskVersion) throw new Error("Mask selection was canceled.");
      const submitted = await api("/api/mask", {
        source: asset.name, target: snapshot.maskTarget, model: snapshot.maskModel, ...(qwen && { panel: "qwen" }),
      });
      if (version !== taskVersion) { await api("/api/cancel", { id: submitted.id }); throw new Error("Mask selection was canceled."); }
      task = { ...submitted, source: source.id, width: image.width, height: image.height, review, key: maskSignature(snapshot, source.id) };
      await persist("maskTask", task);
      $("#mask-cancel").hidden = false;
      return await finishSelection(task, version);
    } catch (failure) {
      if (version === taskVersion) { task = null; busy = false; $("#mask-status").textContent = ""; refresh(); }
      throw failure;
    }
  }
  async function prepareMask(settings, original, source, qwen = false) {
    if (!settings.maskEnabled) return { image: null, region: null };
    let selection = usableMask(settings, original);
    if (settings.maskAuto && !selection) selection = await createMask(settings, original, false, qwen);
    const selected = selection && effective(selection, source.width, source.height, settings);
    if (!selected?.region) throw new Error("Select or paint an area to edit first.");
    const image = canvas(source.width, source.height), ctx = image.getContext("2d");
    ctx.fillStyle = "black"; ctx.fillRect(0, 0, image.width, image.height); ctx.drawImage(selected.canvas, 0, 0);
    return { image, region: selected.region };
  }
  $("#source-paste").addEventListener("click", () => { if (isEdit()) void setImage("source", clipboardImage); });
  for (const kind of ["source", "reference"]) {
    $(`#${kind}-pick`).addEventListener("click", () => $(`#${kind}-file`).click());
    $(`#${kind}-file`).addEventListener("change", (event) => { const file = event.target.files[0]; if (file) setImage(kind, file); event.target.value = ""; });
    $(`#${kind}-remove`).addEventListener("click", () => setImage(kind, null));
    $(`#${kind}-pick`).addEventListener("dragover", (event) => { event.preventDefault(); event.currentTarget.classList.add("drag-over"); });
    $(`#${kind}-pick`).addEventListener("dragleave", (event) => event.currentTarget.classList.remove("drag-over"));
    $(`#${kind}-pick`).addEventListener("drop", (event) => { event.preventDefault(); event.currentTarget.classList.remove("drag-over"); if (event.dataTransfer.files[0]) setImage(kind, event.dataTransfer.files[0]); });
  }
  document.addEventListener("paste", (event) => {
    if (!isEdit() || document.querySelector("dialog[open]")) return;
    const file = [...event.clipboardData.files].find(isImageFile);
    if (file) { event.preventDefault(); setImage(document.activeElement.id === "reference-pick" ? "reference" : "source", file); }
  });
  window.addEventListener("resize", () => { if (dialog.open) moveView(); });
  return {
    editFrameMask(frame, selection, accept) {
      acceptFrameMask = accept;
      openMask(selection, null, frame);
    },
    load, refresh, hasSource: () => !!images.source, isLoading: () => !!loading.size, isBusy: () => busy || !!pendingSelection || !!loading.size,
    setSource, isSourceLoading: () => loading.has("source"),
    async transfer(file, options) {
      if (!(file instanceof Blob) || !isImageFile(file)) throw new Error("Image Edit accepts an image.");
      if (!await setSource(file, options)) throw new Error("The Image Edit source changed during the transfer.");
    },
    async stop() { stopped = true; taskVersion++; task = null; busy = false; pendingSelection = null; await persist("maskTask", null); },
    async prepareQwen(settings) {
      const original = images.source;
      if (!original) throw new Error("Add a source image first.");
      const source = qwenWorking(original);
      const { image } = await prepareMask(settings, original, source, true);
      const [asset, mask] = await Promise.all([upload(source, { qwen: true }), image && upload(image, { qwen: true })]);
      return { source: asset.name, mask: mask?.name || null };
    },
    async prepare(settings) {
      if (!images.source) throw new Error("Add a source image first.");
      const original = images.source, source = working(original, settings.processingMP), reference = images.reference ? working(images.reference, 1) : null;
      const { image, region } = await prepareMask(settings, original, source);
      const [a, b, c] = await Promise.all([upload(source), reference && upload(reference), image && upload(image, { mask: true })]);
      return { source: a.name, reference: b?.name || null, mask: c?.name || null, region };
    },
  };
}
