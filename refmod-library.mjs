import { lstat, readlink, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, parse, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { InputError, boolean, file, number, text } from "./workflow.mjs";

export const REFMOD_DEFAULTS = { refmod: "", refmodStrength: 1 };
export const REFMOD_NODES = ["MiniMaxH3RefModsLoader", "MiniMaxH3RefModApply"];
export const STUDIO_REFMODS_DIRECTORY = fileURLToPath(new URL("./User/refmods", import.meta.url));
export const STUDIO_MODEL_PATHS = fileURLToPath(new URL("./arcshift-model-paths.yaml", import.meta.url));

export function refmodIsEnabled(settings) {
  return settings.refmodEnabled === undefined || boolean(settings.refmodEnabled, "RefMod activation");
}

export function loadVisualRefmod(graph, settings, catalog, prefix) {
  if (!refmodIsEnabled(settings)) return null;
  const refmod = text(settings.refmod ?? "", "RefMod", 1000);
  if (!refmod) return null;
  const strength = number(settings.refmodStrength, "RefMod strength", 0, 1);
  if (strength === 0) return null;

  const name = file(refmod, catalog.refmods || [], "Visual RefMod");
  const inputs = { show_info: false, components_1: "Visual" };
  for (let slot = 1; slot <= 8; slot++) {
    inputs[`mod_${slot}`] = slot === 1 ? name : "(none)";
    inputs[`strength_${slot}`] = slot === 1 ? strength : 1;
    inputs[`copies_${slot}`] = 1;
  }
  const [loader] = REFMOD_NODES;
  const loaderId = `${prefix}_refmod`;
  graph[loaderId] = { class_type: loader, inputs };
  return [loaderId, 0];
}

export function applyVisualRefmod(graph, settings, catalog, conditioning, prefix) {
  const mods = loadVisualRefmod(graph, settings, catalog, prefix);
  if (!mods) return conditioning;
  const applyId = `${prefix}_refmod_apply`;
  const [, apply] = REFMOD_NODES;
  graph[applyId] = { class_type: apply, inputs: {
    conditioning, mods, override: false, retention: 1, curve_direction: "constant",
    curve_shape: "linear", curve_value: 1, scramble_seed: -1,
  } };
  return [applyId, 0];
}

const unsafeFolder = () => new InputError("RefMods must stay in a local User/refmods or ComfyUI models/refmods folder.", 403);
const canonical = (path) => process.platform === "win32" ? normalize(path).toLowerCase() : normalize(path);
export const sameRefmodPath = (a, b) => typeof a === "string" && canonical(a) === canonical(b);

async function directDirectory(directory) {
  const { root } = parse(directory);
  if (!isAbsolute(directory) || (process.platform === "win32" && (!/^[a-y]:\\$/i.test(root)))) throw unsafeFolder();
  let current = root;
  for (const part of directory.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (!(await lstat(current)).isDirectory()) throw unsafeFolder();
  }
}

export async function checkUserRefmodDirectory(directory) {
  await directDirectory(dirname(dirname(directory)));
  for (const path of [dirname(directory), directory]) {
    try { if (!(await lstat(path)).isDirectory()) throw unsafeFolder(); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
  }
}

export async function deleteLibraryRefmod(entry, modelsDirectory, userDirectory) {
  const parts = entry.name.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\:<>"|?*\x00-\x1f]|[ .]$/.test(part))) throw unsafeFolder();
  const models = resolve(modelsDirectory);
  try {
    const relative = join(...parts) + ".safetensors";
    let target = join(userDirectory, relative);
    if (!sameRefmodPath(entry.path, target)) {
      await directDirectory(dirname(models));
      const physical = (await lstat(models)).isSymbolicLink() ? resolve(dirname(models), await readlink(models)) : models;
      target = join(physical, "refmods", relative);
      if (![join(models, "refmods", relative), target].some((path) => sameRefmodPath(entry.path, path))) throw unsafeFolder();
    }
    await directDirectory(dirname(target));
    const info = await lstat(target);
    if (!info.isFile() || info.nlink !== 1) throw unsafeFolder();
    await unlink(target);
  } catch (error) {
    if (error instanceof InputError) throw error;
    if (error.code === "ENOENT") throw new InputError("This RefMod is no longer available. Reconnect to refresh the library.", 404);
    throw new InputError(`Could not delete ${parts.at(-1)} from the RefMod library.`, 409);
  }
}
