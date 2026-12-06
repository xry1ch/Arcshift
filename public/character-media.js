import { isImageFile, openImage } from "./image-input.js";
import { photoRemixSize } from "./character-size.js";
import { processingSize } from "./mask-tools.js";
import { readDraftAsset, writeDraftAsset } from "./draft-media.js";

export function png(bitmap, width, height) {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not prepare the image.")), "image/png");
  });
}

async function clipboardImage() {
  let items;
  try { items = await navigator.clipboard?.read(); }
  catch { throw new Error("Allow clipboard access or press Ctrl+V to paste the photo."); }
  if (!items) throw new Error("Press Ctrl+V to paste the photo.");
  for (const item of items) {
    const type = item.types.find((value) => value.startsWith("image/"));
    if (type) return item.getType(type);
  }
  throw new Error("No image on the clipboard. Copy a photo and try again.");
}

async function photo(file, keepOriginal) {
  const { bitmap, blob } = await openImage(file);
  try {
    const { width, height } = bitmap;
    processingSize(width, height, 16, 1);
    const scale = Math.min(1, 512 / Math.max(width, height));
    const thumbnail = await png(bitmap, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    return { name: file.name || "Pasted photo", blob: keepOriginal ? file : blob, thumbnail, width, height };
  } finally { bitmap.close(); }
}

export async function uploadCharacterPhoto(blob, panel, megapixels) {
  const { bitmap } = await openImage(blob);
  let bytes;
  try {
    const { width, height } = panel === "character-swap"
      ? processingSize(bitmap.width, bitmap.height, 16, 1, 2048)
      : photoRemixSize(bitmap.width, bitmap.height, megapixels);
    bytes = await png(bitmap, width, height);
  } finally { bitmap.close(); }
  return uploadCharacterPng(bytes, panel);
}

export async function uploadCharacterPng(bytes, panel) {
  const response = await fetch(`/api/upload?panel=${panel}`, {
    method: "POST", headers: { "Content-Type": "image/png" }, body: bytes, signal: AbortSignal.timeout(90_000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not upload the photo.");
  return result.name;
}

export function createCharacterMedia({ isActive, onBusyChange, panel = "character" }) {
  const swap = panel === "character-swap";
  const storageKey = swap ? "character-swap-source" : "character-krea2-source";
  const root = document.querySelector(swap ? "#swap-composition" : "#character-composition");
  const fileInput = root.querySelector('input[type="file"]');
  const notice = root.querySelector('[role="alert"]');
  const source = root.querySelector('[data-character-slot="source"]');
  const directHeading = source.querySelector("[data-character-direct]");
  const libraryHost = source.querySelector("[data-character-library]");
  const pick = source.querySelector("[data-character-pick]");
  const thumbnail = source.querySelector("[data-character-image]");
  const placeholder = source.querySelector("[data-character-placeholder]");
  const remove = source.querySelector("[data-character-remove]");
  const paste = source.querySelector("[data-character-paste]");
  const name = source.querySelector("[data-character-name]");
  let loadPromise, loaded = false, opening = false, image = null, url = "";

  function error(message = "") {
    notice.hidden = !message;
    notice.textContent = message;
  }
  function show(next) {
    if (url) URL.revokeObjectURL(url);
    image = next;
    url = image ? URL.createObjectURL(image.thumbnail) : "";
    if (image) thumbnail.src = url;
    else thumbnail.removeAttribute("src");
    thumbnail.hidden = remove.hidden = name.hidden = !image;
    placeholder.hidden = !!image;
    name.textContent = name.title = image?.name || "";
  }
  function setBusy(busy) {
    opening = busy;
    source.setAttribute("aria-busy", String(busy));
    pick.setAttribute("aria-disabled", String(busy));
    paste.setAttribute("aria-disabled", String(busy));
    remove.disabled = busy;
    onBusyChange();
  }
  async function update(readFile, libraryImage) {
    if (!loaded || opening || !isActive()) return;
    error(); setBusy(true);
    try {
      const next = readFile ? await photo(await readFile(), !swap) : null;
      if (next && libraryImage) next.libraryImage = libraryImage;
      show(next);
      try { await writeDraftAsset(storageKey, next); }
      catch { error("Arcshift storage is unavailable. The photo selection applies to this session."); }
    } catch (failure) { error(failure.message); }
    finally { setBusy(false); }
  }

  pick.addEventListener("click", () => {
    if (loaded && !opening && isActive()) fileInput.click();
  });
  paste.addEventListener("click", () => update(clipboardImage));
  remove.addEventListener("click", async () => {
    await update();
    if (isActive()) pick.focus();
  });
  pick.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (!opening && event.dataTransfer.types.includes("Files")) pick.classList.add("drag-over");
  });
  pick.addEventListener("dragleave", ({ relatedTarget }) => {
    if (!pick.contains(relatedTarget)) pick.classList.remove("drag-over");
  });
  pick.addEventListener("drop", (event) => {
    event.preventDefault();
    pick.classList.remove("drag-over");
    const [file] = event.dataTransfer.files;
    if (file) void update(() => file);
  });
  fileInput.addEventListener("change", () => {
    const [file] = fileInput.files;
    fileInput.value = "";
    if (file) void update(() => file);
  });
  document.addEventListener("paste", (event) => {
    if (event.defaultPrevented || !loaded || opening || !isActive() || document.querySelector("dialog[open]")) return;
    const file = [...event.clipboardData.files].find(isImageFile);
    if (!file) return;
    event.preventDefault();
    void update(() => file);
  });
  return {
    load() {
      return loadPromise ||= (async () => {
        try {
          const saved = await readDraftAsset(storageKey);
          const restored = !swap && saved === undefined ? (await readDraftAsset("character-photos"))?.source : saved;
          if (restored?.blob instanceof Blob && restored.thumbnail instanceof Blob) {
            if (!swap && (!restored.width || !restored.height)) {
              const { bitmap } = await openImage(restored.blob);
              restored.width = bitmap.width;
              restored.height = bitmap.height;
              bitmap.close();
            }
            show(restored);
          }
        } catch { error("Could not restore the photo. Add it again."); }
        loaded = true;
        onBusyChange();
      })();
    },
    showLibrary(enabled) {
      directHeading.hidden = pick.hidden = enabled;
      libraryHost.hidden = !enabled;
    },
    libraryTarget: () => ({
      host: libraryHost,
      notice,
      selected: image?.libraryImage,
      select: (name) => update(async () => {
        const response = await fetch(`/api/pasted-image?${new URLSearchParams({ filename: name })}`, { signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error((await response.json()).error || "Could not open the library image.");
        return new File([await response.blob()], name.split("/").at(-1));
      }, name),
    }),
    hasSource: () => !!image,
    isBusy: () => !loaded || !!opening,
    outputSize: (megapixels) => image && photoRemixSize(image.width, image.height, megapixels),
    async prepare(megapixels) {
      if (!image) throw new Error(swap ? "Add a pose image first." : "Add a source photo first.");
      return { source: await uploadCharacterPhoto(image.blob, panel, megapixels) };
    },
  };
}
