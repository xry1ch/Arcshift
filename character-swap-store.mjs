import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { characterCoverFields } from "./character-profile-store.mjs";
import { buildCharacterSwapMosaic } from "./character-swap-mosaic.mjs";
import { CHARACTER_SWAP_IDENTITY_MODES } from "./character-swap.mjs";
import { MAX_IMAGE_BYTES, PREPARED_ASSET_PREFIX, pngAsset } from "./images.mjs";
import { InputError, choice, number } from "./workflow.mjs";

const profileIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const photoIdPattern = /^[a-f0-9]{64}$/;
const prefix = "data:image/png;base64,";
const pngEnd = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
const maxPhotoBytes = 5 * 1024 * 1024;
const minPhotos = 2, maxPhotos = 6;
const maxSide = 1024;
const coverKeys = ["cover", "coverSource", "coverCrop"];

function profileName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 80) throw new InputError("Enter a character name from 1 to 80 characters.");
  return name;
}

function photoInfo(bytes) {
  if (bytes.length > maxPhotoBytes || !bytes.subarray(-pngEnd.length).equals(pngEnd)) {
    throw new InputError("Choose a complete PNG identity photo up to 5 MiB.");
  }
  const { name, width, height } = pngAsset(bytes, 1);
  if (Math.max(width, height) > maxSide) throw new InputError("Identity photos can be up to 1024 px per side.");
  return { id: name.slice(PREPARED_ASSET_PREFIX.length, -4), width, height };
}

function decodePhoto(value) {
  const maxEncoded = 4 * Math.ceil(maxPhotoBytes / 3);
  if (typeof value !== "string" || !value.startsWith(prefix) || value.length > prefix.length + maxEncoded) {
    throw new InputError("Choose a PNG identity photo up to 5 MiB.");
  }
  const encoded = value.slice(prefix.length), bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) throw new InputError("Choose a valid PNG identity photo.");
  return bytes;
}

function verifyPhotoCount(images) {
  if (!Array.isArray(images) || images.length < minPhotos || images.length > maxPhotos) {
    throw new InputError("Add 2 to 6 identity photos.");
  }
}

function verifyUniquePhotos(images) {
  if (new Set(images.map(({ id }) => id)).size !== images.length) throw new InputError("Add distinct identity photos.");
}

function swapCoverFields(data) {
  const cover = characterCoverFields(data);
  return cover.cover ? cover : {};
}

function profileRevision(profile) {
  const fields = [profile.name, ...profile.images.map(({ id }) => id)];
  if (profile.cover) fields.push(profile.cover, profile.coverSource ?? null, profile.coverCrop ?? null);
  if (profile.identityMode !== "mosaic") fields.push(profile.identityMode);
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

function withUrls(profile, parentId) {
  const id = parentId ? `${parentId}.${profile.id}` : profile.id;
  return { ...profile, id, revision: profileRevision(profile), images: profile.images.map((image) => ({
    ...image, url: `/api/character-swap/image?${new URLSearchParams({ profileId: id, photoId: image.id })}`,
  })) };
}

const fileInfo = (path) => lstat(path).catch((error) => { if (error.code !== "ENOENT") throw error; });

async function folder(path, create = false) {
  if (create) await mkdir(path, { recursive: true });
  const info = await fileInfo(path);
  if (info && !info.isDirectory()) throw new InputError("Character Swap storage must use ordinary folders.", 500);
  return Boolean(info);
}

async function writeAtomic(path, data) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx");
  try {
    try { await handle.writeFile(data); await handle.sync(); }
    finally { await handle.close(); }
    const target = await fileInfo(path);
    if (target && !target.isFile()) throw new InputError("Character Swap storage must use ordinary files.", 409);
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(() => {}); }
}

function photoLibrary(directory, parentId) {
  const root = resolve(directory), metadata = join(root, "profiles.json"), photos = join(root, "photos");
  const mosaics = join(root, "mosaics");
  const photoPath = (id) => join(photos, `${id}.png`);
  const mosaicPath = (profile, version = "mosaic-v2") => {
    const key = createHash("sha256").update(JSON.stringify([version, ...profile.images.map(({ id }) => id)])).digest("hex");
    return join(mosaics, `${profile.id}-${key}.png`);
  };

  async function readProfiles() {
    if (!await folder(root)) return [];
    const existing = await fileInfo(metadata);
    if (!existing) return [];
    try {
      if (!existing.isFile()) throw new Error("Invalid Character Swap file.");
      const data = JSON.parse(await readFile(metadata, "utf8"));
      if (!Array.isArray(data?.profiles) || Object.keys(data).length !== 1) throw new Error("Invalid Character Swap library.");
      const profiles = data.profiles.map((profile) => {
        if (typeof profile?.id !== "string" || !profileIdPattern.test(profile.id)
          || Object.keys(profile).some((key) => !["id", "name", "images", "identityMode", ...coverKeys].includes(key))) throw new Error("Invalid Character Swap profile.");
        const { identityMode = "mosaic" } = profile;
        choice(identityMode, CHARACTER_SWAP_IDENTITY_MODES, "Identity photo mode");
        verifyPhotoCount(profile.images);
        const images = profile.images.map((image) => {
          if (typeof image?.id !== "string" || !photoIdPattern.test(image.id)
            || Object.keys(image).some((key) => !["id", "width", "height"].includes(key))) throw new Error("Invalid identity photo.");
          return { id: image.id, width: number(image.width, "Photo width", 16, maxSide, true), height: number(image.height, "Photo height", 16, maxSide, true) };
        });
        verifyUniquePhotos(images);
        return { id: profile.id, name: profileName(profile.name), identityMode, images, ...swapCoverFields(profile) };
      });
      if (new Set(profiles.map(({ id }) => id)).size !== profiles.length
        || new Set(profiles.map(({ name }) => name.toLowerCase())).size !== profiles.length) throw new Error("Duplicate Character Swap profile.");
      return profiles;
    } catch {
      const file = parentId ? `presets/${parentId}/profiles.json` : "profiles.json";
      throw new InputError(`User/character-swap/${file} is invalid. Fix the file before changing character profiles.`, 500);
    }
  }

  function profileIndex(profiles, id) {
    if (typeof id !== "string" || !profileIdPattern.test(id)) throw new InputError("Invalid Character Swap profile ID.");
    const index = profiles.findIndex((profile) => profile.id === id);
    if (index < 0) throw new InputError("This Character Swap profile is no longer available.", 404);
    return index;
  }

  async function readPhoto(image) {
    if (!await folder(photos)) throw new InputError("This identity photo is unavailable.", 404);
    const path = photoPath(image.id), info = await fileInfo(path);
    if (!info?.isFile()) throw new InputError("This identity photo is unavailable.", 404);
    try {
      if (info.size > maxPhotoBytes) throw new Error("Oversized identity photo.");
      const bytes = await readFile(path);
      const { id, width, height } = photoInfo(bytes);
      if (id !== image.id || width !== image.width || height !== image.height) throw new Error("Changed identity photo.");
      return bytes;
    } catch { throw new InputError("An identity photo is damaged or changed. Replace it in the character profile.", 409); }
  }

  async function prepareMosaic(profile, created) {
    if (!await folder(mosaics)) await folder(mosaics, true);
    const path = mosaicPath(profile), existing = await fileInfo(path);
    if (existing && !existing.isFile()) throw new InputError("Character Swap storage must use ordinary files.", 409);
    if (existing && existing.size <= MAX_IMAGE_BYTES) {
      const bytes = await readFile(path);
      if (bytes.subarray(-pngEnd.length).equals(pngEnd)) {
        try {
          pngAsset(bytes, 1);
          return bytes;
        } catch (error) { if (!(error instanceof InputError)) throw error; }
      }
    }

    const tiles = await Promise.all(profile.images.map(readPhoto));
    const bytes = await buildCharacterSwapMosaic(tiles);
    pngAsset(bytes, 1);
    await writeAtomic(path, bytes);
    if (!existing) created?.push(path);
    await unlink(mosaicPath(profile, "mosaic-v1")).catch(() => {});
    return bytes;
  }

  async function update({ action, id, revision, profile }) {
    if (!["create", "edit", "delete"].includes(action)) throw new InputError("Invalid Character Swap profile action.");
    const profiles = await readProfiles();
    const index = action === "create" ? profiles.length : profileIndex(profiles, id);
    const previous = profiles[index];
    if (previous && revision !== undefined && revision !== profileRevision(previous)) {
      throw new InputError("This Character Swap profile changed. Reopen it and try again.", 409);
    }
    const uploads = new Map();
    if (action === "delete") profiles.splice(index, 1);
    else {
      const name = profileName(profile?.name);
      const { identityMode = previous?.identityMode ?? "mosaic" } = profile;
      choice(identityMode, CHARACTER_SWAP_IDENTITY_MODES, "Identity photo mode");
      if (parentId && name.toLowerCase() === "original") throw new InputError("Original is reserved for the character's first photo set.");
      if (profiles.some((item, position) => position !== index && item.name.toLowerCase() === name.toLowerCase())) {
        throw new InputError(parentId ? "A preset with this name already exists." : "A character with this name already exists.", 409);
      }
      const submitted = profile.images === undefined && previous ? previous.images : profile.images;
      verifyPhotoCount(submitted);
      const images = submitted.map((image) => {
        if (image?.data !== undefined) {
          const bytes = decodePhoto(image.data), photo = photoInfo(bytes);
          uploads.set(photo.id, bytes);
          return photo;
        }
        const retained = previous?.images.find(({ id }) => id === image?.id);
        if (!retained) throw new InputError("Choose an identity photo for this profile.");
        return retained;
      });
      verifyUniquePhotos(images);
      const coverData = previous && !coverKeys.some((key) => Object.hasOwn(profile, key)) ? previous : profile;
      profiles[index] = { id: previous?.id ?? randomUUID(), name, identityMode, images, ...swapCoverFields(coverData) };
    }

    const created = [];
    let hasPhotos;
    try {
      await folder(root, true);
      hasPhotos = await folder(photos, action !== "delete");
      if (action !== "delete") {
        for (const image of profiles[index].images) {
          const bytes = uploads.get(image.id), path = photoPath(image.id);
          if (!bytes) { await readPhoto(image); continue; }
          const existing = await fileInfo(path);
          if (existing) {
            if (!existing.isFile()) throw new InputError("Character Swap storage must use ordinary files.", 409);
            try { await readPhoto(image); continue; }
            catch (error) { if (error.status !== 409) throw error; }
          }
          await writeAtomic(path, bytes);
          if (!existing) created.push(path);
        }
        await prepareMosaic(profiles[index], created);
      }
      await writeAtomic(metadata, `${JSON.stringify({ profiles }, null, 2)}\n`);
    } catch (error) {
      for (const path of created) await unlink(path).catch(() => {});
      if (error instanceof InputError) throw error;
      throw new InputError("Could not save Character Swap profiles.", 500);
    }

    if (previous && hasPhotos) {
      const retained = new Set(profiles.flatMap(({ images }) => images.map((image) => image.id)));
      for (const { id } of previous.images) if (!retained.has(id)) await unlink(photoPath(id)).catch(() => {});
    }
    if (previous && (action === "delete" || mosaicPath(previous) !== mosaicPath(profiles[index]))) {
      if (await folder(mosaics).catch(() => false)) {
        await Promise.all(["mosaic-v1", "mosaic-v2"].map((version) => unlink(mosaicPath(previous, version)).catch(() => {})));
      }
    }
    return profiles;
  }

  async function find(id) {
    const profiles = await readProfiles();
    return profiles[profileIndex(profiles, id)];
  }

  async function image(profileId, photoId) {
    if (typeof photoId !== "string" || !photoIdPattern.test(photoId)) throw new InputError("Invalid identity photo ID.");
    const profile = await find(profileId);
    const photo = profile.images.find(({ id }) => id === photoId);
    if (!photo) throw new InputError("This identity photo is unavailable.", 404);
    return readPhoto(photo);
  }

  async function resolveIdentity(profileId, expectedPhotoIds, expectedMode) {
    const profile = await find(profileId);
    if (expectedMode !== undefined && profile.identityMode !== expectedMode) {
      throw new InputError("The character's identity photo mode changed. Refresh Arcshift before swapping.", 409);
    }
    if (expectedPhotoIds && (profile.images.length !== expectedPhotoIds.length || profile.images.some(({ id }, index) => id !== expectedPhotoIds[index]))) {
      throw new InputError("The character’s identity photos changed. Refresh Arcshift before swapping.", 409);
    }
    const identity = profile.identityMode === "individual" ? { photos: await Promise.all(profile.images.map(readPhoto)) }
      : { mosaic: await prepareMosaic(profile) };
    return { profile: withUrls(profile, parentId), ...identity };
  }

  return { read: readProfiles, update, find, image, resolve: resolveIdentity };
}

export function createCharacterSwapStore(directory = fileURLToPath(new URL("./User/character-swap", import.meta.url))) {
  const characters = photoLibrary(directory);
  // Keep the original library readable by releases without preset support.
  const root = join(directory, "presets");
  const presets = (parentId) => photoLibrary(join(root, parentId), parentId);
  let pending = Promise.resolve();
  function serialize(operation) {
    const task = pending.then(operation);
    pending = task.catch(() => {});
    return task;
  }

  async function read(originals) {
    const profiles = (originals ?? await characters.read()).map(profile => withUrls(profile));
    if (profiles.length && await folder(root)) {
      const saved = new Set(await readdir(root));
      await Promise.all(profiles.filter(({ id }) => saved.has(id)).map(async profile => {
        const items = await presets(profile.id).read();
        if (items.length) profile.presets = items.map(item => withUrls(item, profile.id));
      }));
    }
    return { profiles };
  }

  async function locate(key) {
    if (typeof key !== "string" || !key.includes(".")) return { library: characters, id: key };
    const [parentId, id, extra] = key.split(".", 3);
    if (extra !== undefined || !profileIdPattern.test(id)) throw new InputError("Invalid character preset ID.");
    await characters.find(parentId);
    await folder(root);
    return { library: presets(parentId), parentId, id };
  }

  async function update(data) {
    if (data.parentId !== undefined) {
      if (data.action !== "create") throw new InputError("Choose a saved preset to edit.");
      await characters.find(data.parentId);
      await folder(root);
      await presets(data.parentId).update(data);
      return read();
    }
    const { library, id, parentId } = await locate(data.id);
    if (parentId) {
      if (data.action === "create") throw new InputError("Choose a saved character for this preset.");
      await library.update({ ...data, id });
      return read();
    }
    if (data.action === "delete") {
      await characters.find(id);
      const children = await folder(root) ? await presets(id).read() : [];
      const expected = data.presetRevisions ?? [];
      if (!Array.isArray(expected) || expected.length !== children.length || children.some((child, i) => expected[i] !== profileRevision(child))) {
        throw new InputError("This character's presets changed. Reopen it and try again.", 409);
      }
      const remaining = await characters.update(data);
      for (const child of children) await presets(id).update({ action: "delete", id: child.id });
      return read(remaining);
    }
    return read(await characters.update(data));
  }

  return {
    read: () => serialize(() => read()),
    update: data => serialize(() => update(data)),
    find: key => serialize(async () => {
      const { library, parentId, id } = await locate(key);
      return withUrls(await library.find(id), parentId);
    }),
    image: (key, photoId) => serialize(async () => {
      const { library, id } = await locate(key);
      return library.image(id, photoId);
    }),
    resolve: (key, ids, mode) => serialize(async () => {
      const { library, id } = await locate(key);
      return library.resolve(id, ids, mode);
    }),
  };
}
