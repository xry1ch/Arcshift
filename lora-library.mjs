import { randomUUID } from "node:crypto";
import { lstat, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { coverImage } from "./character-profile-store.mjs";
import { storageDirectory, storagePath } from "./onboarding-storage.mjs";
import { ordinaryDirectory } from "./workspace-store.mjs";
import { boolean, InputError, text } from "./workflow.mjs";

const coverId = /^[a-f0-9-]{36}$/;

export function loraPath(name) {
  const path = storagePath(name, "LoRA");
  if (!path || path !== name.replaceAll("\\", "/") || !/\.(safetensors|ckpt|pt|pth|bin|sft|pkl)$/i.test(path)) throw new InputError("Select a LoRA file.");
  return path;
}

function sourceUrl(value) {
  const url = text(value, "Source URL", 2048).trim();
  if (!url) return "";
  const parsed = URL.parse(url);
  if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new InputError("Enter an http or https link without credentials.");
  }
  if (parsed.href.length > 2048) throw new InputError("Use a shorter source URL.");
  return parsed.href;
}

async function deleteModel(models, name) {
  const parts = name.split("/");
  const filename = parts.pop();
  const folder = models && await storageDirectory(models, ["loras", ...parts].join("/"));
  const path = folder && join(folder, filename);
  if (!path || !(await lstat(path).catch(() => null))?.isFile()) {
    throw new InputError("Only local files inside ComfyUI’s models/loras folder can be deleted.", 409);
  }
  try { await unlink(path); }
  catch { throw new InputError("Could not delete the LoRA. Check file permissions and whether it is in use.", 409); }
}

export function createLoraLibrary(directory, modelsDirectory, catalogNames) {
  const file = join(directory, "loras.json");
  const covers = join(directory, "lora-covers");
  const image = (id) => join(covers, id + ".jpg");
  let pending = Promise.resolve();

  async function read() {
    try {
      if (!await ordinaryDirectory(directory)) return {};
      if (!(await lstat(file)).isFile()) throw new Error();
      const entries = JSON.parse(await readFile(file, "utf8"));
      if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error();
      for (const entry of Object.values(entries)) {
        if (typeof entry.favorite !== "boolean" || (entry.cover !== null && !coverId.test(entry.cover))) throw new Error();
        entry.url = sourceUrl(entry.url);
      }
      return entries;
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw new InputError("Could not read User/loras.json. Check the file before editing LoRAs.", 500);
    }
  }

  async function change({ action, name, favorite, url, cover, triggerWords, confirm }, observed) {
    const path = loraPath(name);
    const key = path.toLowerCase();
    const entries = await read();
    const previous = entries[key] ?? { favorite: false, url: "", cover: null };
    const entry = { ...previous };
    let bytes;
    if (action === "favorite") entry.favorite = boolean(favorite, "Favorite");
    else if (action === "save") {
      // Merge inside the write queue so edits made during a lookup win, including removals.
      if (observed) {
        if (previous.url || observed.url) url = previous.url;
        if (previous.triggerWords || observed.triggerWords) triggerWords = undefined;
        if (previous.cover || observed.cover) cover = undefined;
        if (url === previous.url && !triggerWords && !cover) return {};
      }
      entry.url = sourceUrl(url);
      if (triggerWords !== undefined) {
        entry.triggerWords = text(triggerWords, "Trigger words", 4096).trim();
        if (!entry.triggerWords) delete entry.triggerWords;
      }
      if (cover !== undefined) {
        const jpeg = coverImage(cover, "cover", 640, 96);
        entry.cover = jpeg ? randomUUID() : null;
        if (jpeg) bytes = Buffer.from(jpeg.split(",")[1], "base64");
      }
    } else if (action === "delete") {
      if (confirm !== name || !(await catalogNames()).includes(name)) throw new InputError("Confirm a LoRA from the current catalog.");
      if (!entries[key]) {
        await deleteModel(await modelsDirectory(), path);
        return {};
      }
    } else throw new InputError("Unknown LoRA action.");
    if (action === "delete" || !(entry.favorite || entry.url || entry.cover || entry.triggerWords)) delete entries[key];
    else entries[key] = entry;
    const temporary = file + "." + randomUUID() + ".tmp";
    await ordinaryDirectory(directory, true);
    if (bytes || previous.cover) await ordinaryDirectory(covers, true);
    try {
      if (bytes) await writeFile(image(entry.cover), bytes, { flag: "wx" });
      await writeFile(temporary, JSON.stringify(entries, null, 2), { flag: "wx" });
      if (action === "delete") await deleteModel(await modelsDirectory(), path);
      await rename(temporary, file);
    } catch (error) {
      if (bytes) await unlink(image(entry.cover)).catch(() => {});
      throw error;
    } finally { await unlink(temporary).catch(() => {}); }
    if (previous.cover && previous.cover !== entries[key]?.cover) await unlink(image(previous.cover)).catch(() => {});
    return { entry: entries[key] };
  }

  return {
    read,
    update(data, observed) {
      const result = pending.then(() => change(data, observed));
      pending = result.catch(() => {});
      return result;
    },
    async cover(id) {
      if (!coverId.test(id) || !await ordinaryDirectory(directory) || !await ordinaryDirectory(covers)
        || !(await lstat(image(id)).catch(() => null))?.isFile()) throw new InputError("LoRA cover unavailable.", 404);
      return readFile(image(id));
    },
  };
}
