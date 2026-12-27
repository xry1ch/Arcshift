import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { MAX_IMAGE_BYTES } from "./images.mjs";
import { MAX_POST_BYTES } from "./post.mjs";
import { InputError } from "./workflow.mjs";
import { MAX_QWEN_EDIT_REFERENCES } from "./qwen-image-edit.mjs";
import { draftSettings, persistedQueueJob, withoutPrompts } from "./public/workspace-state.js";

const stateKey = /^workflow-studio\.(?:[a-z0-9-]+\.)*[a-z0-9-]+$/i;
const sessionKeys = ["jobs", "job", "selectedJob"].map((key) => `workflow-studio.krea2.${key}`);
const jobsKey = sessionKeys[0];
const imagesKey = "workflow-studio.krea2.savedImages";
const clipsKey = "workflow-studio.video.clips";
const inputsRevisionKey = "workflow-studio.krea2.savedImageInputsRevision";
export const recentSavesLimits = [4, 8, 16, 32];
const jobId = /^[\w-]{1,100}$/;
const metadataLimit = 1024 * 1024;
const stateLimit = 16 * metadataLimit;
const draftLimits = {
  "video-edit-source": MAX_POST_BYTES, "video-edit-picture": MAX_IMAGE_BYTES, "video-edit-picture-swap": MAX_IMAGE_BYTES,
  "video-edit-picture-change": MAX_IMAGE_BYTES, "video-edit-picture-background": MAX_IMAGE_BYTES, "video-edit-picture-scene": MAX_IMAGE_BYTES,
  source: MAX_IMAGE_BYTES, reference: MAX_IMAGE_BYTES, mask: MAX_IMAGE_BYTES, maskTask: 0,
  prunaReferences: 15 * MAX_IMAGE_BYTES,
  qwenReferences: MAX_QWEN_EDIT_REFERENCES * MAX_IMAGE_BYTES,
  "character-photos": 2 * MAX_IMAGE_BYTES,
  "character-krea2-source": MAX_IMAGE_BYTES,
  "character-swap-source": MAX_IMAGE_BYTES,
  "character-swap-references": 4 * MAX_IMAGE_BYTES,
  "i2i-source": MAX_IMAGE_BYTES,
  "post-image": MAX_IMAGE_BYTES, "post-video": MAX_POST_BYTES, "post-watermark": MAX_IMAGE_BYTES,
  "video-first-frame": MAX_IMAGE_BYTES, "video-enhance-reference": MAX_IMAGE_BYTES,
  "video-last-frame": MAX_IMAGE_BYTES, "video-ref-first-frame": MAX_IMAGE_BYTES, "video-references": MAX_POST_BYTES,
};
const draftsWithText = ["video-first-frame", "mask", "maskTask"];

// Animate and Auto mask also keep prompt text in the JSON header before the media bytes.
async function clearDraftText(path, key) {
  const stat = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return;
  const invalid = () => new InputError("Could not read the saved draft to clear its prompt.", 500);
  if (!stat.isFile() || stat.size < 4 || stat.size > draftLimits[key] + metadataLimit) throw invalid();
  const draft = await readFile(path);
  const offset = 4 + draft.readUInt32BE();
  if (offset > draft.length || offset > metadataLimit + 4) throw invalid();
  let header, data;
  try {
    header = JSON.parse(draft.toString("utf8", 4, offset));
    if (!header) return;
    data = JSON.parse(header.data);
  } catch { throw invalid(); }
  if (key === "video-first-frame" && data?.animationDraft?.prompt !== undefined) delete data.animationDraft.prompt;
  else if (key !== "video-first-frame" && data?.key !== undefined) delete data.key;
  else return;
  const encoded = Buffer.from(JSON.stringify({ ...header, data: JSON.stringify(data) }));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(encoded.length);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, [size, encoded, draft.subarray(offset)], { flag: "wx" });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(() => {}); }
}

function validValues(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every((key) => key.length <= 120 && stateKey.test(key));
}

function mergeJobs(previous, delta) {
  if (!delta || typeof delta !== "object" || Array.isArray(delta)
    || Object.keys(delta).some((key) => !["add", "update", "remove"].includes(key))) throw new InputError("Invalid workspace job changes.");
  const { add = [], update = [], remove = [] } = delta;
  const validId = (id) => typeof id === "string" && jobId.test(id);
  const validJob = (entry) => entry && typeof entry === "object" && !Array.isArray(entry) && validId(entry.id);
  if (!Array.isArray(add) || !add.every(validJob) || !Array.isArray(update) || !update.every(validJob)
    || !Array.isArray(remove) || !remove.every(validId)) throw new InputError("Invalid workspace job changes.");
  const jobs = new Map((Array.isArray(previous) ? previous : []).filter(validJob).map((entry) => [entry.id, entry]));
  for (const entry of add) if (!jobs.has(entry.id)) jobs.set(entry.id, entry);
  for (const entry of update) if (jobs.has(entry.id)) jobs.set(entry.id, entry);
  for (const id of remove) jobs.delete(id);
  return [...jobs.values()];
}

function imageHistory(values) {
  return Array.isArray(values[imagesKey]) ? values[imagesKey] : [];
}

export function workspacePreferences(state) {
  const rememberPrompts = (state?.rememberPrompts ?? state?.rememberInputs) !== false;
  const rememberMedia = (state?.rememberMedia ?? state?.rememberInputs) !== false;
  return {
    rememberPrompts, rememberMedia, rememberInputs: rememberPrompts && rememberMedia,
    recentSavesLimit: recentSavesLimits.includes(state?.recentSavesLimit) ? state.recentSavesLimit : 8,
  };
}

function withoutSavedInputs(entry) {
  return { ...entry, settings: withoutPrompts(entry.settings) };
}

function withoutOriginalImage(clip) {
  if (!clip.source?.originalImage) return clip;
  const { originalImage, originalRefModel, ...source } = clip.source;
  return { ...clip, source };
}

function timelineClip({ source, ...clip }) {
  return {
    ...clip, ...(source.profile && { width: source.profile.width, height: source.profile.height, loras: source.loras ?? source.profile.loras }),
    ...(source.originalImage && { hasOriginalImage: true, originalRefModel: source.originalRefModel ?? "" }),
  };
}

function persistedWorkspace(values, { rememberPrompts, rememberMedia, recentSavesLimit }) {
  const stored = { ...values };
  if (!rememberPrompts || !rememberMedia) {
    for (const [key, value] of Object.entries(stored)) {
      if (!rememberPrompts && key.endsWith(".lastEnhancedPrompt")) delete stored[key];
      if (key.endsWith(".settings") && value && typeof value === "object" && !Array.isArray(value)) {
        stored[key] = draftSettings(value, rememberPrompts, rememberMedia);
      }
    }
    if (!rememberMedia && Array.isArray(stored[clipsKey])) stored[clipsKey] = stored[clipsKey].map(withoutOriginalImage);
  }
  if (Array.isArray(stored[imagesKey])) {
    const images = stored[imagesKey].slice(0, recentSavesLimit);
    stored[imagesKey] = rememberPrompts ? images : images.map(withoutSavedInputs);
  }
  if (Array.isArray(stored[jobsKey])) {
    stored[jobsKey] = stored[jobsKey].filter((entry) => entry && typeof entry.id === "string" && jobId.test(entry.id))
      .map((entry) => persistedQueueJob(entry, rememberPrompts));
  }
  const legacy = stored[sessionKeys[1]];
  if (legacy && typeof legacy.id === "string" && jobId.test(legacy.id)) {
    stored[sessionKeys[1]] = persistedQueueJob(legacy, rememberPrompts);
  } else {
    delete stored[sessionKeys[1]];
  }
  return stored;
}

export async function ordinaryDirectory(path, create = false) {
  const stat = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (stat && !stat.isDirectory()) throw new InputError("The Arcshift data folder must be an ordinary directory.", 500);
  if (!stat && create) {
    await mkdir(path, { recursive: true });
    return ordinaryDirectory(path);
  }
  return Boolean(stat);
}

export function createWorkspaceStore(directory, readSettings) {
  const preferences = async () => workspacePreferences(await readSettings());
  directory = resolve(directory);
  const stateFile = join(directory, "workspace.json");
  const drafts = join(directory, "drafts");
  let pending = Promise.resolve();
  let draftVersion = 0, promptVersion = 0;

  function serialize(operation) {
    const next = pending.then(operation);
    pending = next.catch(() => {});
    return next;
  }

  async function readState() {
    try {
      if (!await ordinaryDirectory(directory)) return {};
      const stat = await lstat(stateFile);
      if (stat.isFile() && stat.size <= stateLimit) {
        const values = JSON.parse(await readFile(stateFile, "utf8"));
        if (validValues(values)) return values;
      }
    } catch (error) {
      if (error.code === "ENOENT") return {};
    }
    throw new InputError("User/workspace.json could not be read. Check the file before saving settings.", 500);
  }

  async function writeState(values, options) {
    const contents = JSON.stringify(persistedWorkspace(values, options ?? await preferences()), null, 2) + "\n";
    if (Buffer.byteLength(contents) > stateLimit) throw new InputError("The workspace data is too large.", 413);
    const temporary = `${stateFile}.${randomUUID()}.tmp`;
    await ordinaryDirectory(directory, true);
    try {
      await writeFile(temporary, contents, { flag: "wx" });
      await rename(temporary, stateFile);
    } finally { await unlink(temporary).catch(() => {}); }
  }

  async function draftDirectory(create = false) {
    return await ordinaryDirectory(directory, create) && await ordinaryDirectory(drafts, create);
  }

  function draftPath(key) {
    if (!Object.hasOwn(draftLimits, key)) throw new InputError("Unknown draft input.", 404);
    return join(drafts, `${key}.draft`);
  }

  async function removeDraft(key) {
    await unlink(draftPath(key)).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  return {
    async read() {
      // A reload can follow the previous page's last draft write immediately.
      await pending;
      const values = persistedWorkspace(await readState(), await preferences());
      delete values[inputsRevisionKey];
      if (values[clipsKey]) values[clipsKey] = values[clipsKey].map(timelineClip);
      return values;
    },
    async approvedVideo(id) {
      const values = await readState();
      const saved = imageHistory(values).find(item => item.id === id && item.panel === "video" && !item.originalVideo);
      return saved?.image ?? values[clipsKey]?.find(clip => clip.id === id)?.image;
    },
    async videoSource(id) {
      const clip = (await readState())[clipsKey]?.find((item) => item.id === id);
      return clip?.image ? { ...clip.source, image: clip.image } : clip?.source;
    },
    async videoSequence(id) {
      const clips = (await readState())[clipsKey] ?? [];
      const sequence = [];
      let clip = clips.find((item) => item.id === id);
      while (clip && sequence.length < clips.length) {
        sequence.unshift(clip.source);
        clip = clips.find((item) => item.id === clip.parent);
      }
      if (sequence.length < 2) throw new InputError("Choose a sequence with at least two approved clips.");
      return sequence;
    },
    archiveClip({ source, ...clip }) {
      return serialize(async () => {
        const values = await readState();
        const clips = values[clipsKey] ?? [];
        const parent = clips.find((item) => item.source.checkpoint === source.previous);
        const existing = clips.find((item) => item.id === clip.id);
        if (existing) return timelineClip(existing);
        const options = await preferences();
        if (!source.originalImage && parent?.source.originalImage) source = { ...source, originalImage: parent.source.originalImage };
        const entry = { ...clip, parent: parent?.id ?? null, source };
        values[clipsKey] = [...clips, entry].slice(-256);
        await writeState(values, options);
        return timelineClip(options.rememberMedia ? entry : withoutOriginalImage(entry));
      });
    },
    savedImageInputPolicy() {
      return serialize(async () => ({
        revision: (await readState())[inputsRevisionKey] ?? 0,
        rememberPrompts: (await preferences()).rememberPrompts,
      }));
    },
    async savedImages() {
      const { rememberPrompts, recentSavesLimit } = await preferences();
      const images = imageHistory(await readState()).slice(0, recentSavesLimit);
      return rememberPrompts ? images : images.map(withoutSavedInputs);
    },
    clearSavedImages(ids) {
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && jobId.test(id))) throw new InputError("Invalid recent save IDs.");
      return serialize(async () => {
        const values = await readState();
        const remove = new Set(ids);
        values[imagesKey] = imageHistory(values).filter(({ id }) => !remove.has(id));
        await writeState(values);
      });
    },
    archiveImage({ inputsRevision, ...entry }) {
      return serialize(async () => {
        const values = await readState();
        const previous = imageHistory(values);
        const options = await preferences();
        const existing = previous.find(({ id }) => id === entry.id);
        if (existing) return options.rememberPrompts ? existing : withoutSavedInputs(existing);
        // Unversioned ComfyUI captures can predate a privacy reset.
        const keepInputs = options.rememberPrompts && inputsRevision === (values[inputsRevisionKey] ?? 0);
        const saved = keepInputs ? entry : withoutSavedInputs(entry);
        const images = [saved, ...previous].sort((a, b) => b.savedAt - a.savedAt).slice(0, options.recentSavesLimit);
        if (!images.includes(saved)) return null;
        values[imagesKey] = images;
        if (Array.isArray(values[jobsKey])) values[jobsKey] = values[jobsKey].filter(({ id }) => id !== saved.id);
        if (values[sessionKeys[2]] === saved.id) delete values[sessionKeys[2]];
        await writeState(values, options);
        return saved;
      });
    },
    update(values, jobs) {
      if (!validValues(values) || [imagesKey, inputsRevisionKey, clipsKey].some((key) => Object.hasOwn(values, key))) {
        throw new InputError("Invalid workspace settings.");
      }
      return serialize(async () => {
        const current = await readState();
        const merged = { ...current, ...values };
        for (const [key, value] of Object.entries(values)) if (value === null) delete merged[key];
        if (jobs !== undefined) merged[jobsKey] = mergeJobs(merged[jobsKey], jobs);
        const saved = new Set(imageHistory(current).map(({ id }) => id));
        if (saved.size && Array.isArray(merged[jobsKey])) merged[jobsKey] = merged[jobsKey].filter(({ id }) => !saved.has(id));
        if (saved.has(merged[sessionKeys[2]])) delete merged[sessionKeys[2]];
        await writeState(merged);
      });
    },
    updatePreferences(changes, saveSettings) {
      return serialize(async () => {
        const options = { ...await preferences(), ...changes };
        const forgetMedia = changes.rememberMedia === false;
        const forgetPrompts = changes.rememberPrompts === false;
        const hasDrafts = (forgetMedia || forgetPrompts) && await draftDirectory();
        if (forgetMedia) draftVersion++;
        if (forgetPrompts) promptVersion++;
        const values = await readState();
        if (forgetPrompts) values[inputsRevisionKey] = randomUUID();
        if (Object.keys(values).length) await writeState(values, options);
        if (hasDrafts) {
          if (forgetMedia) await Promise.all(Object.keys(draftLimits).map(removeDraft));
          else for (const key of draftsWithText) await clearDraftText(draftPath(key), key);
        }
        return saveSettings();
      });
    },
    clearJobs() {
      return serialize(async () => {
        draftVersion++;
        const values = await readState();
        if (sessionKeys.some((key) => Object.hasOwn(values, key))) {
          for (const key of sessionKeys) delete values[key];
          await writeState(values);
        }
        if (await draftDirectory()) await removeDraft("maskTask");
      });
    },
    async openDraft(key) {
      const path = draftPath(key);
      if ((await preferences()).rememberMedia && await draftDirectory()) {
        try {
          if ((await lstat(path)).isFile()) return await open(path, "r");
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
      throw new InputError("No saved draft input.", 404);
    },
    async saveDraft(key, request) {
      const path = draftPath(key);
      const version = draftVersion, prompts = promptVersion;
      if (request.headers["content-type"] !== "application/octet-stream") throw new InputError("Expected workspace draft data.", 415);
      const limit = draftLimits[key] + metadataLimit;
      const tooLarge = () => new InputError("This draft input is too large.", 413);
      if (Number(request.headers["content-length"]) > limit) throw tooLarge();
      const initial = await preferences();
      if (!initial.rememberMedia) return;
      await draftDirectory(true);
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        let size = 0;
        await pipeline((async function* () {
          for await (const chunk of request.iterator({ destroyOnReturn: false })) {
            size += chunk.length;
            if (size > limit) throw tooLarge();
            yield chunk;
          }
        })(), createWriteStream(temporary, { flags: "wx" }));
        if (size < 4) throw new InputError("Invalid draft data.");
        await serialize(async () => {
          const current = await preferences();
          if (version !== draftVersion || !current.rememberMedia) return;
          if (draftsWithText.includes(key) && (!initial.rememberPrompts || !current.rememberPrompts || prompts !== promptVersion)) {
            await clearDraftText(temporary, key);
          }
          await rename(temporary, path);
        });
      } finally { await unlink(temporary).catch(() => {}); }
    },
  };
}
