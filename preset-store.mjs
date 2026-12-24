import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CHARACTER_SECTIONS } from "./i2i.mjs";
import { EDIT_PRESETS } from "./klein.mjs";
import { FINISH_FIELDS, FINISH_PRESETS, InputError } from "./workflow.mjs";
import { MAX_VIDEO_SECONDS, videoPresetSettings } from "./public/video-size.js";

const SCOPES = ["generation", "edit", "qwen", "i2i", "pruna", "video", "video-settings", "character", "character-remix", "character-swap", "enhance", "image-enhance", "finish"];
const CHARACTER_KEYS = [
  "character_trigger", "character_info", "identity_mode", "output_style", "prompt_detail", "additional_instructions",
  ...CHARACTER_SECTIONS.flatMap(({ ignore, override }) => [ignore, override]),
];
const BUILT_IN_ENHANCE_NAMES = {
  enhance: [],
  "image-enhance": ["custom", ...EDIT_PRESETS.map(({ name }) => name.toLowerCase())],
};
const BUILT_IN_FINISH_NAMES = ["custom", "workflow default", ...FINISH_PRESETS.map(({ name }) => name.toLowerCase())];
const nameKey = (name) => name.toLowerCase();
const presetName = (value) => typeof value === "string" && value.length <= 80 ? value.trim() : "";
const validStrength = (value) => Number.isFinite(value) && Math.abs(value) <= 100;

function normalizePreset(scope, preset) {
  const name = presetName(preset?.name);
  if (!name) return null;

  if (scope === "video-settings") {
    const value = preset.settings;
    if (!value || !["mp", "dimensions"].includes(value.scaleMode)
      || ![value.width, value.height].every(n => Number.isInteger(n) && n >= 32 && n <= 4096 && n % 32 === 0)
      || value.width * value.height > 16_000_000
      || !Number.isFinite(value.megapixels) || value.megapixels < 0.1 || value.megapixels > 16
      || !Number.isInteger(value.steps) || value.steps < 1 || value.steps > 10000
      || !Number.isInteger(value.duration) || value.duration < 1 || value.duration > MAX_VIDEO_SECONDS
      || !Number.isFinite(value.sparseRatio) || value.sparseRatio < 0 || value.sparseRatio > 0.95
      || ![value.sampler, value.scheduler].every(id => typeof id === "string" && id.trim() && id.length <= 256)
      || ![value.lowVram, value.h3Cache, value.unloadTextEncoder, value.unloadH3].every(flag => typeof flag === "boolean")) return null;
    return { name, settings: videoPresetSettings(value) };
  }

  if (scope === "finish") {
    const { finish } = preset;
    if (BUILT_IN_FINISH_NAMES.includes(nameKey(name)) || !finish || !FINISH_FIELDS.every(({ key, min, max }) => Number.isFinite(finish[key]) && finish[key] >= min && finish[key] <= max)) return null;
    return { name, finish: Object.fromEntries(FINISH_FIELDS.map(({ key }) => [key, finish[key]])) };
  }

  if (scope === "enhance" || scope === "image-enhance") {
    const id = `custom:${nameKey(name)}`;
    const { text } = preset;
    if (preset.id !== id || BUILT_IN_ENHANCE_NAMES[scope].includes(nameKey(name))
      || typeof text !== "string" || !text.trim() || text.length > 100_000) return null;
    return { id, name, text };
  }

  if (scope === "character") {
    const { character } = preset;
    if (!character || !CHARACTER_KEYS.every((key) => key.startsWith("ignore_") ? typeof character[key] === "boolean"
      : typeof character[key] === "string" && character[key].length <= 100_000)
      || !["prepend_exact", "model_integrates"].includes(character.identity_mode)
      || !["natural_language", "hybrid", "booru_tags"].includes(character.output_style)
      || !["balanced", "precise_reconstruction"].includes(character.prompt_detail)) return null;
    return { name, character: Object.fromEntries(CHARACTER_KEYS.map((key) => [key, character[key]])) };
  }

  const { loras } = preset;
  const maxLoras = scope.startsWith("character-") ? 63 : 64;
  if (!Array.isArray(loras) || loras.length > maxLoras || !loras.every((item) => item && typeof item.name === "string"
    && typeof item.enabled === "boolean" && validStrength(item.strength)
    && (item.strengthClip == null || validStrength(item.strengthClip)))) return null;
  return { name, loras: loras.map(({ name, enabled, strength, strengthClip }) => ({ name, enabled, strength, strengthClip: strengthClip ?? null })) };
}

function normalizeLibrary(data, skipInvalid = false) {
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((scope) => !SCOPES.includes(scope))) return null;
  const library = {};
  for (const scope of SCOPES) {
    const source = Object.hasOwn(data, scope) ? data[scope] : [];
    if (!Array.isArray(source)) return null;
    const presets = source.map((preset) => normalizePreset(scope, preset));
    if (!skipInvalid && presets.some((preset) => !preset)) return null;
    library[scope] = presets.filter(Boolean);
  }
  return library;
}

export function createPresetStore(file = fileURLToPath(new URL("./User/presets.json", import.meta.url))) {
  let pending = Promise.resolve();

  async function read() {
    let contents;
    try { contents = await readFile(file, "utf8"); }
    catch (error) {
      if (error.code === "ENOENT") return normalizeLibrary({});
      throw new InputError("Could not read User/presets.json.", 500);
    }
    try {
      const library = normalizeLibrary(JSON.parse(contents));
      if (library) return library;
    } catch {}
    throw new InputError("User/presets.json is invalid. Fix the file before changing presets.", 500);
  }

  async function write(library) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(file), { recursive: true });
      const handle = await open(temporary, "wx");
      try {
        try {
          await handle.writeFile(`${JSON.stringify(library, null, 2)}\n`, "utf8");
          await handle.sync();
        } finally { await handle.close(); }
        await rename(temporary, file);
      } finally { await unlink(temporary).catch(() => {}); }
    } catch {
      throw new InputError("Could not save User/presets.json.", 500);
    }
  }

  function update({ action, scope, preset, name, presets }) {
    const task = pending.then(async () => {
      const library = await read();
      if (action === "import") {
        const imported = normalizeLibrary(presets, true);
        if (!imported) throw new InputError("Invalid preset library.");
        let changed = false;
        for (const scope of SCOPES) {
          const existing = new Set(library[scope].map(({ name }) => nameKey(name)));
          for (const item of imported[scope]) {
            const key = nameKey(item.name);
            if (existing.has(key)) continue;
            existing.add(key);
            library[scope].push(item);
            changed = true;
          }
        }
        if (changed) await write(library);
        return library;
      }

      if (!SCOPES.includes(scope)) throw new InputError("Invalid preset scope.");
      if (action === "save" || action === "edit") {
        const item = normalizePreset(scope, preset);
        if (!item) throw new InputError("Invalid preset.");
        const index = library[scope].findIndex(({ name }) => nameKey(name) === nameKey(item.name));
        if (action === "edit") {
          const previousName = nameKey(presetName(name));
          if (!previousName) throw new InputError("Invalid preset name.");
          const previous = library[scope].findIndex(({ name }) => nameKey(name) === previousName);
          if (previous < 0) throw new InputError("This preset is no longer available.", 404);
          if (index >= 0 && index !== previous) throw new InputError("A preset with this name already exists.", 409);
          library[scope][previous] = item;
        } else if (index < 0) library[scope].push(item); else library[scope][index] = item;
      } else if (action === "delete") {
        const key = nameKey(presetName(name));
        if (!key) throw new InputError("Invalid preset name.");
        const index = library[scope].findIndex(({ name }) => nameKey(name) === key);
        if (index < 0) return library;
        library[scope].splice(index, 1);
      } else {
        throw new InputError("Invalid preset action.");
      }
      await write(library);
      return library;
    });
    pending = task.catch(() => {});
    return task;
  }

  return { read, update };
}
