import { boolean, InputError, text } from "./workflow.mjs";

const modelForPanel = new Map([
  ["generation", "krea2"],
  ["i2i", "krea2"],
  ["character", "krea2"],
  ["edit", "klein"],
  ["qwen", "qwen-image-2.1"],
  ["pruna", "h3-image"],
  ["character-swap", "h3-image"],
  ["video", "h3-video"],
  ["video-edit", "h3-video"],
]);
const modelIds = new Set(modelForPanel.values());

function relativePath(value) {
  if (typeof value !== "string" || /[<>:"|?*\x00-\x1f]/.test(value)) return null;
  const parts = value.split(/[\\/]/);
  return parts.some((part) => !part || /[. ]$/.test(part)) ? null : parts.join("/");
}

function folderScope(value) {
  if (typeof value !== "string") return null;
  const folder = /[\\/]\*$/.test(value) ? value.slice(0, -2) : value.replace(/[\\/]+$/, "");
  return relativePath(folder);
}

export function loraFolders(loras, directories = []) {
  const folders = new Map();
  const paths = directories.concat(loras.filter((lora) => typeof lora === "string" && /[\\/]/.test(lora)));
  for (const path of paths) {
    const parent = relativePath(path)?.split("/", 1)[0];
    if (parent && !folders.has(parent.toLowerCase())) folders.set(parent.toLowerCase(), parent);
  }
  return [...folders.values()].sort((a, b) => a.localeCompare(b));
}

export function validateLoraFolders(input) {
  const { global, folders = {} } = input ?? {};
  boolean(global, "Global LoRA folders");
  if (!folders || typeof folders !== "object" || Array.isArray(folders)) {
    throw new InputError("Choose valid LoRA folders.");
  }
  const selected = {};
  for (const [model, value] of Object.entries(folders)) {
    if (!modelIds.has(model)) throw new InputError("Choose a workflow for its LoRA folder.");
    const folder = text(value, "LoRA folder", 1024).trim();
    if (!folder) continue;
    const path = folderScope(folder);
    if (!path) throw new InputError("Enter a folder path relative to models/loras.");
    selected[model] = path;
  }
  return { global, folders: selected };
}

export function loraChoices(loras, panel, settings) {
  if (settings?.global !== false) return loras;
  const folder = folderScope(settings.folders?.[modelForPanel.get(panel)]);
  if (!folder) return loras;
  const prefix = folder.toLowerCase() + "/";
  return loras.filter((lora) => relativePath(lora)?.toLowerCase().startsWith(prefix));
}
