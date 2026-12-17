import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { InputError, number, text } from "./workflow.mjs";

const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const coverPrefix = "data:image/jpeg;base64,";
const nameKey = (name) => name.toLowerCase();
const minWeight = 0.4, maxWeight = 1;

export const characterWeight = (value) => number(value, "Character LoRA weight", minWeight, maxWeight);

export function characterTriggerWord(value) {
  if (value === undefined) return "";
  if (typeof value !== "string") throw new InputError("Trigger word must be text.");
  const trigger = value.trim();
  if (trigger.length > 120) throw new InputError("Trigger word can be up to 120 characters.");
  return trigger;
}

function jpegFits(bytes, maxSide) {
  if (bytes.length < 20 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  let hasFrame = false;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (offset + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length - 2) return false;
    if (marker === 0xda) return hasFrame && offset + length < bytes.length - 2;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8 || hasFrame) return false;
      const height = bytes.readUInt16BE(offset + 3), width = bytes.readUInt16BE(offset + 5);
      if (!height || !width || height > maxSide || width > maxSide) return false;
      hasFrame = true;
    }
    offset += length;
  }
  return false;
}

export function coverImage(value, label, maxSide, maxKiB) {
  if (value == null) return null;
  const maxBytes = maxKiB * 1024;
  const invalid = () => new InputError(`Choose a JPEG ${label} up to ${maxSide} px per side and ${maxKiB} KiB.`);
  if (typeof value !== "string" || !value.startsWith(coverPrefix) || value.length > coverPrefix.length + maxBytes * 4 / 3) throw invalid();
  const encoded = value.slice(coverPrefix.length);
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > maxBytes || bytes.toString("base64") !== encoded || !jpegFits(bytes, maxSide)) throw invalid();
  return value;
}

export function characterCoverFields({ cover: thumbnail, coverSource: source, coverCrop: crop }) {
  const cover = coverImage(thumbnail, "cover", 256, 48);
  const coverSource = coverImage(source, "cover source", 640, 96);
  if (!coverSource && crop == null) return { cover };
  if (!cover || !coverSource || !crop || typeof crop !== "object" || Array.isArray(crop) || Object.keys(crop).length !== 3) {
    throw new InputError("Cover editing requires a cover, its source image and framing details.");
  }
  const coverCrop = {
    x: number(crop.x, "Cover center X", 0, 1), y: number(crop.y, "Cover center Y", 0, 1),
    zoom: number(crop.zoom, "Cover zoom", 1, 3),
  };
  return { cover, coverSource, coverCrop };
}

function characterTraits(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new InputError("Character traits must be a list of text entries.");
  const traits = new Map();
  for (const item of value) {
    if (typeof item !== "string") throw new InputError("Each character trait must be text.");
    const trait = item.trim();
    if (!trait) continue;
    if (trait.length > 120) throw new InputError("Each character trait can be up to 120 characters.");
    const key = nameKey(trait);
    if (traits.has(key)) continue;
    if (traits.size === 24) throw new InputError("Add up to 24 character traits.");
    traits.set(key, trait);
  }
  return [...traits.values()];
}

function profileFields(profile) {
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new InputError("Enter a character profile.");
  const name = typeof profile.name === "string" ? profile.name.trim() : "";
  if (!name || name.length > 80) throw new InputError("Enter a character name from 1 to 80 characters.");
  const lora = text(profile.lora, "Character LoRA", 1000);
  if (!/^KREA[\\/]/i.test(lora) || lora.split(/[\\/]/).some((part) => !part || /[<>:"|?*\x00-\x1f]|[. ]$/.test(part))) {
    throw new InputError("Choose a Krea LoRA.");
  }
  const weight = characterWeight(profile.weight);
  const cover = characterCoverFields(profile);
  const traits = characterTraits(profile.traits);
  const triggerWord = characterTriggerWord(profile.triggerWord);
  return { name, lora, weight, ...cover, ...(traits.length && { traits }), ...(triggerWord && { triggerWord }) };
}

function profileIndex(profiles, id) {
  if (typeof id !== "string" || !idPattern.test(id)) throw new InputError("Invalid character profile ID.");
  const index = profiles.findIndex((profile) => profile.id === id);
  if (index < 0) throw new InputError("This character profile is no longer available.", 404);
  return index;
}

export function createCharacterProfileStore(file = fileURLToPath(new URL("./User/characters.json", import.meta.url))) {
  let pending = Promise.resolve();

  async function read() {
    let raw;
    try { raw = await readFile(file, "utf8"); }
    catch (error) {
      if (error.code === "ENOENT") return { profiles: [] };
      throw new InputError("Could not read User/characters.json.", 500);
    }
    try {
      const library = JSON.parse(raw);
      if (!Array.isArray(library?.profiles) || Object.keys(library).length !== 1) throw new Error("Invalid character library.");
      const profiles = library.profiles.map((profile) => {
        if (typeof profile?.id !== "string" || !idPattern.test(profile.id)
          || Object.keys(profile).some((key) => !["id", "name", "lora", "weight", "cover", "coverSource", "coverCrop", "traits", "triggerWord"].includes(key))) throw new Error("Invalid character profile.");
        const weight = number(profile.weight, "Character LoRA weight", -4, 2);
        return { id: profile.id, ...profileFields({ ...profile, weight: Math.min(maxWeight, Math.max(minWeight, weight)) }) };
      });
      if (new Set(profiles.map(({ id }) => id)).size !== profiles.length
        || new Set(profiles.map(({ name }) => nameKey(name))).size !== profiles.length) throw new Error("Duplicate character profile.");
      return { profiles };
    } catch { throw new InputError("User/characters.json is invalid. Fix the file before changing character profiles.", 500); }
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
    } catch { throw new InputError("Could not save User/characters.json.", 500); }
  }

  function update({ action, id, profile }) {
    const task = pending.then(async () => {
      if (!["create", "edit", "delete"].includes(action)) throw new InputError("Invalid character profile action.");
      const library = await read();
      const { profiles } = library;
      const index = action === "create" ? profiles.length : profileIndex(profiles, id);
      if (action === "delete") profiles.splice(index, 1);
      else {
        const fields = profileFields(profile);
        if (action === "edit") {
          const previous = profiles[index];
          for (const key of ["traits", "triggerWord"]) {
            if (profile[key] === undefined && previous[key] !== undefined) fields[key] = previous[key];
          }
        }
        if (profiles.some(({ name }, position) => position !== index && nameKey(name) === nameKey(fields.name))) {
          throw new InputError("A character with this name already exists.", 409);
        }
        profiles[index] = { id: action === "create" ? randomUUID() : id, ...fields };
      }
      await write(library);
      return library;
    });
    pending = task.catch(() => {});
    return task;
  }

  return { read, update, async find(id) { const { profiles } = await read(); return profiles[profileIndex(profiles, id)]; } };
}
