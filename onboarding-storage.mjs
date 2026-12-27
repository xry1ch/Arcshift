import { lstat, opendir, readlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { InputError, text } from "./workflow.mjs";

export const workspaceTasks = ["generation", "edit", "i2i", "character", "video", "video-edit", "post"];
const invalidPart = /[<>:"|?*\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const isRecord = (value) => value && typeof value === "object" && !Array.isArray(value);

export function storagePath(value, label) {
  const path = text(value ?? "", label, 512).trim().replaceAll("\\", "/");
  if (!path) return "";
  const parts = path.replace(/\/+$/, "").split("/");
  if (parts.some((part) => !part || invalidPart.test(part))) {
    throw new InputError(`${label}: enter a relative subfolder.`);
  }
  return parts.join("/");
}

export function validateStorage(value) {
  if (!isRecord(value) || (value.tabs !== undefined && !isRecord(value.tabs))) throw new InputError("Enter valid storage settings.");
  const tabs = {};
  for (const [task, settings] of Object.entries(value.tabs || {})) {
    if (!workspaceTasks.includes(task) || !isRecord(settings)) throw new InputError("Choose a valid workspace for its storage settings.");
    const inputFolder = storagePath(settings.inputFolder, "Input folder");
    const outputFolder = storagePath(settings.outputFolder, "Output folder");
    const prefix = text(settings.prefix ?? "", "Filename prefix", 100).trim();
    if (/[\\/]/.test(prefix) || invalidPart.test(prefix)) throw new InputError("Filename prefix: enter a file name without folders.");
    if (task === "generation" && inputFolder) throw new InputError("Image Generation uses text input.");
    if (inputFolder || outputFolder || prefix) tabs[task] = { inputFolder, outputFolder, prefix };
  }
  return { tabs, galleryFolder: storagePath(value.galleryFolder, "Image Library folder") };
}

export function storageTask(panel, mode) {
  if (panel === "pruna") return mode === "edit" ? "edit" : "generation";
  if (panel === "qwen") return "edit";
  if (panel === "character-swap") return "character";
  return workspaceTasks.includes(panel) ? panel : "";
}

export function storagePrefix(original, settings) {
  if (!settings?.outputFolder && !settings?.prefix) return original;
  const parts = original.replaceAll("\\", "/").split("/");
  const prefix = parts.pop();
  return [settings.outputFolder || parts.join("/"), settings.prefix || prefix].filter(Boolean).join("/");
}

function localRoot(path, followConfiguredLink = false) {
  if (typeof path !== "string" || path.includes("\0") || !isAbsolute(path)) return null;
  const drive = followConfiguredLink ? /^[a-z]:[\\/]/i : /^[a-y]:[\\/]/i;
  if (process.platform === "win32" && !drive.test(path)) return null;
  return resolve(path);
}

async function directoryInfo(path) {
  try { return await lstat(path); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw new InputError("Could not read the configured storage folder.");
  }
}

async function checkDirectory(path, allowMissing, resolveRootLink = false, followConfiguredLink = false) {
  const checked = localRoot(path, !resolveRootLink && followConfiguredLink);
  if (!checked) throw new InputError("The configured storage folder is unavailable on this computer.");
  const ancestors = [checked];
  while (dirname(ancestors.at(-1)) !== ancestors.at(-1)) ancestors.push(dirname(ancestors.at(-1)));
  for (const folder of ancestors.reverse()) {
    const info = await directoryInfo(folder);
    if (!info) return allowMissing ? checked : null;
    if (info.isDirectory()) continue;
    if (resolveRootLink && folder === checked && info.isSymbolicLink()) {
      const target = await readlink(folder).catch(() => null);
      if (target && (!(isAbsolute(target) || /^[a-z]:/i.test(target)) || localRoot(target, followConfiguredLink))) {
        return checkDirectory(resolve(dirname(folder), target), allowMissing, false, followConfiguredLink);
      }
    }
    throw new InputError("Choose a folder inside the configured storage directory.");
  }
  return checked;
}

export async function storageDirectory(root, folder = "", { allowMissing = false, followConfiguredLink = false } = {}) {
  const relative = storagePath(folder, "Storage folder");
  const base = await checkDirectory(root, allowMissing, true, followConfiguredLink);
  return base && (relative ? checkDirectory(join(base, ...relative.split("/")), allowMissing, false, followConfiguredLink) : base);
}

export async function storageDisplayPath(root) {
  const path = localRoot(root);
  if (!path) return root;
  const parent = dirname(path);
  if (!await checkDirectory(parent, false).catch(() => null)) return path;
  // Read the configured link locally so the label also works when its destination is unavailable.
  const target = await readlink(path).catch(() => null);
  if (!target) return path;
  const displayTarget = process.platform === "win32"
    ? target.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[a-z]:[\\/])/i, "")
    : target;
  return resolve(parent, displayTarget);
}

export async function storageFolders(root, options) {
  const base = await storageDirectory(root, "", options);
  if (!base) return [];
  const folders = [];
  let remaining = 2000;
  async function visit(directory, prefix = "", depth = 1) {
    const entries = await opendir(directory).catch(() => null);
    if (!entries) return;
    for await (const entry of entries) {
      if (--remaining < 0 || folders.length >= 100) break;
      if (!entry.isDirectory() || /[\\/]/.test(entry.name) || invalidPart.test(entry.name)) continue;
      const path = join(directory, entry.name);
      if (!(await directoryInfo(path))?.isDirectory()) continue;
      const folder = prefix ? prefix + "/" + entry.name : entry.name;
      folders.push(folder);
      if (depth < 3) await visit(path, folder, depth + 1);
    }
  }
  await visit(base);
  return folders.sort((a, b) => a.localeCompare(b));
}
