import { clipboardImage, isImageFile, openImage } from "./image-input.js";
import { readDraftAsset, writeDraftAsset } from "./draft-media.js";
import { boundedImageSize } from "./mask-tools.js";

const MAX_REFERENCES = 15;

function encodePng(bitmap, width, height) {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  canvas.getContext("2d").drawImage(bitmap, 0, 0, width, height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not prepare the image.")), "image/png"));
}

async function preview(file) {
  const { bitmap, blob } = await openImage(file);
  try {
    const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
    const thumbnail = await encodePng(bitmap, Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    return { name: file.name || "Image", blob, thumbnail, url: URL.createObjectURL(thumbnail) };
  } finally { bitmap.close(); }
}

async function upload(image, maxLongEdge, maxShortEdge, refmod) {
  const { bitmap } = await openImage(image.blob);
  let blob;
  try {
    const { width, height } = boundedImageSize(bitmap.width, bitmap.height, maxLongEdge, maxShortEdge);
    blob = await encodePng(bitmap, width, height);
  } finally { bitmap.close(); }
  const response = await fetch(refmod ? "/api/post-upload?kind=image" : "/api/post-upload?kind=image&panel=edit", { method: "POST", headers: { "Content-Type": "image/png" }, body: blob, signal: AbortSignal.timeout(120_000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not upload the image.");
  return result.name;
}

export function createPrunaMedia({ isActive, onChange, editMedia, refmod = false, qwen = false }) {
  const prefix = qwen ? "qwen" : "pruna";
  const draftKey = `${prefix}References`;
  const sourceSlot = refmod ? null : document.querySelector(`#${prefix}-source-slot`);
  const sourcePaste = sourceSlot && document.querySelector(`#${prefix}-source-paste`);
  const referenceSlots = document.querySelector(refmod ? "#refmod-photo-slots" : `#${prefix}-reference-slots`);
  const template = document.querySelector("#pruna-image-slot-template");
  const count = document.querySelector(refmod ? "#refmod-photo-count" : `#${prefix}-reference-count`);
  const notice = document.querySelector(refmod ? "#refmod-photo-error" : `#${prefix}-image-error`);
  const firstReference = sourceSlot ? 1 : 0;
  const maxReferences = refmod ? 16 : qwen ? 9 : MAX_REFERENCES;
  const images = sourceSlot ? [null] : [];
  let opening = null, loadPromise, loaded = refmod;
  const labelFor = (index) => {
    if (index < firstReference) return "image to edit";
    if (qwen) return `<image${index + 1}>`;
    return `${refmod ? "Photo" : "Picture"} ${index + 1}`;
  };

  function error(message = "") {
    notice.textContent = message;
    notice.hidden = !message;
  }

  function render() {
    count.textContent = `${images.length - firstReference} / ${maxReferences}`;
    if (sourcePaste) sourcePaste.disabled = opening !== null;
    slots.forEach(({ root, input, button, img, placeholder, remove, filename }, index) => {
      const image = images[index];
      root.hidden = index > images.length;
      input.multiple = index >= firstReference && !image;
      button.setAttribute("aria-label", `${image ? "Replace" : "Add"} ${labelFor(index)}`);
      button.setAttribute("aria-busy", String(opening === index));
      button.setAttribute("aria-disabled", String(opening !== null));
      remove.disabled = opening !== null;
      img.hidden = remove.hidden = filename.hidden = !image;
      placeholder.hidden = !!image;
      if (image && img.getAttribute("src") !== image.url) img.src = image.url;
      if (!image) img.removeAttribute("src");
      filename.textContent = filename.title = image?.name || "";
    });
  }

  async function changeImages(index, files) {
    if (!loaded || index > images.length || opening !== null || !isActive() || (!files.length && !images[index])) return;
    const limit = index < firstReference || images[index] ? 1 : maxReferences - (images.length - firstReference);
    if (files.length > limit) {
      error(limit === 1 ? "Drop one image on this slot." : `You can add up to ${limit} more reference images.`);
      return;
    }
    opening = index;
    error(); render(); onChange();
    const previews = [];
    try {
      if (index < firstReference) {
        await editMedia.setSource(files[0] ?? null, { validateForKlein: false });
      } else {
        for (const file of files) previews.push(await preview(file));
        if (images[index]) URL.revokeObjectURL(images[index].url);
        images.splice(index, 1, ...previews);
        if (editMedia) {
          const references = images.slice(firstReference).map(({ name, blob, thumbnail }) => ({ name, blob, thumbnail }));
          try { await writeDraftAsset(draftKey, references); }
          catch { error("Arcshift storage is unavailable. The references will remain available for this session."); }
        }
      }
    } catch (failure) {
      for (const image of previews) URL.revokeObjectURL(image.url);
      error(failure.message);
    } finally { opening = null; render(); onChange(); }
  }

  const slots = Array.from({ length: maxReferences + firstReference }, (_, index) => {
    const root = template.content.firstElementChild.cloneNode(true);
    const input = root.querySelector("input");
    const button = root.querySelector(".pruna-image-drop");
    const img = root.querySelector("img");
    const placeholder = root.querySelector(".pruna-drop-content");
    const badge = root.querySelector(".pruna-picture-number");
    const remove = root.querySelector(".pruna-image-remove");
    const filename = root.querySelector(".pruna-image-filename");
    badge.hidden = index < firstReference;
    badge.textContent = labelFor(index);
    placeholder.querySelector("strong").textContent = index < firstReference ? "Drop an image to edit" : refmod ? "Drop a photo" : "Drop a reference";
    remove.title = `Remove ${labelFor(index)}`;
    remove.setAttribute("aria-label", remove.title);
    button.addEventListener("click", () => { if (loaded && opening === null && isActive()) input.click(); });
    input.addEventListener("change", () => { if (input.files.length) void changeImages(index, [...input.files]); input.value = ""; });
    button.addEventListener("dragover", (event) => {
      event.preventDefault();
      if (opening === null && event.dataTransfer.types.includes("Files")) button.classList.add("drag-over");
    });
    button.addEventListener("dragleave", (event) => { if (!button.contains(event.relatedTarget)) button.classList.remove("drag-over"); });
    button.addEventListener("drop", (event) => {
      event.preventDefault();
      button.classList.remove("drag-over");
      if (event.dataTransfer.files.length) void changeImages(index, [...event.dataTransfer.files]);
    });
    remove.addEventListener("click", async () => {
      await changeImages(index, []);
      if (isActive()) button.focus();
    });
    (index < firstReference ? sourceSlot : referenceSlots).append(root);
    return { root, input, button, img, placeholder, remove, filename };
  });
  render();
  sourcePaste?.addEventListener("click", () => void changeImages(0, [clipboardImage]));
  if (editMedia) document.addEventListener("paste", (event) => {
    if (!loaded || !isActive() || document.querySelector("dialog[open]")) return;
    const files = [...event.clipboardData.files].filter(isImageFile);
    if (!files.length) return;
    const index = Math.max(0, slots.findIndex(({ button }) => button === document.activeElement));
    event.preventDefault();
    void changeImages(index, index === 0 ? files.slice(0, 1) : files);
  });

  return {
    load() {
      return loadPromise ||= (async () => {
        try {
          const [, saved] = await Promise.all([editMedia.load(), readDraftAsset(draftKey)]);
          if (Array.isArray(saved)) {
            for (const image of saved.slice(0, maxReferences)) {
              if (image?.blob instanceof Blob && image.thumbnail instanceof Blob) images.push({ ...image, url: URL.createObjectURL(image.thumbnail) });
            }
          }
        } catch { error("Could not restore saved references. Upload them again."); }
        loaded = true; render(); onChange();
      })();
    },
    setSharedSource(source) { images[0] = source; render(); onChange(); },
    ready: () => loaded && !!images[0] && opening === null && !editMedia?.isSourceLoading() && (!qwen || !editMedia.isBusy()),
    async prepare(settings) {
      if (!images[0]) throw new Error(refmod ? "Add at least one photo." : "Attach an image to edit.");
      const inputs = qwen ? images.slice(1) : images.slice();
      const source = qwen ? await editMedia.prepareQwen(settings) : null;
      const [maxLongEdge, maxShortEdge] = refmod ? [1024, 1024] : [1920, 1080];
      const uploaded = [];
      for (const image of inputs) uploaded.push(await upload(image, maxLongEdge, maxShortEdge, refmod));
      return qwen ? { ...source, references: uploaded } : uploaded;
    },
    clear() {
      for (const image of images.splice(firstReference)) URL.revokeObjectURL(image.url);
      error(); render(); onChange();
    },
  };
}
