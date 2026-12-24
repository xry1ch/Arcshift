import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { MAX_IMAGE_BYTES } from "./images.mjs";
import { MAX_POST_BYTES } from "./post.mjs";
import { InputError } from "./workflow.mjs";
import { MAX_QWEN_EDIT_REFERENCES } from "./qwen-image-edit.mjs";
import { historySettingsWithoutInputs } from "./saved-images.mjs";
import { persistedQueueJob } from "./public/workspace-state.js";

const stateKey = /^workflow-studio\.(?:[a-z0-9-]+\.)*[a-z0-9-]+$/i;
const sessionKeys = ["jobs", "job", "selectedJob"].map((key) => `workflow-studio.krea2.${key}`);
const jobsKey = sessionKeys[0];
const imagesKey = "workflow-studio.krea2.savedImages";
const clipsKey = "workflow-studio.video.clips";
const inputsRevisionKey = "workflow-studio.krea2.savedImageInputsRevision";
const savedImageLimit = 8;
const jobId = /^[\w-]{1,100}$/;
const inputFields = ["prompt", "negative", "gridImage", "animationDraftId"];
const metadataLimit = 1024 * 1024;
const stateLimit = 16 * metadataLimit;
const draftLimits = {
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

function withoutSavedInputs(entry) {
  return { ...entry, settings: historySettingsWithoutInputs(entry.settings) };
}

function withoutOriginalImage(clip) {
  if (!clip.source?.originalImage) return clip;
  const { originalImage, originalRefModel, ...source } = clip.source;
  return { ...clip, source };
}

function withoutInputs(values) {
  return Object.fromEntries(Object.entries(values).filter(([key]) => !key.endsWith(".lastEnhancedPrompt")).map(([key, value]) => {
    if (key === imagesKey && Array.isArray(value)) return [key, value.map(withoutSavedInputs)];
    if (key === clipsKey && Array.isArray(value)) return [key, value.map(withoutOriginalImage)];
    if (!key.endsWith(".settings") || !value || typeof value !== "object" || Array.isArray(value)) return [key, value];
    const settings = Object.fromEntries(Object.entries(value).filter(([field]) => !inputFields.includes(field)));
    if (settings.post) settings.post = historySettingsWithoutInputs(settings.post);
    return [key, settings];
  }));
}

function timelineClip({ source, ...clip }) {
  return {
    ...clip, ...(source.profile && { width: source.profile.width, height: source.profile.height, loras: source.loras ?? source.profile.loras }),
    ...(source.originalImage && { hasOriginalImage: true, originalRefModel: source.originalRefModel ?? "" }),
  };
}

function persistedWorkspace(values, rememberInputs) {
  const stored = rememberInputs ? { ...values } : withoutInputs(values);
  if (Array.isArray(stored[jobsKey])) {
    stored[jobsKey] = stored[jobsKey].filter((entry) => entry && typeof entry.id === "string" && jobId.test(entry.id))
      .map((entry) => persistedQueueJob(entry, rememberInputs));
  }
  const legacy = stored[sessionKeys[1]];
  if (legacy && typeof legacy.id === "string" && jobId.test(legacy.id)) {
    stored[sessionKeys[1]] = persistedQueueJob(legacy, rememberInputs);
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

export function createWorkspaceStore(directory, remembersInputs) {
  directory = resolve(directory);
  const stateFile = join(directory, "workspace.json");
  const drafts = join(directory, "drafts");
  let pending = Promise.resolve();
  let draftVersion = 0;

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

  async function writeState(values, rememberInputs) {
    const contents = JSON.stringify(persistedWorkspace(values, rememberInputs ?? await remembersInputs()), null, 2) + "\n";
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
      const values = await readState();
      delete values[inputsRevisionKey];
      if (values[clipsKey]) values[clipsKey] = values[clipsKey].map(timelineClip);
      return persistedWorkspace(values, await remembersInputs());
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
        const remember = await remembersInputs();
        if (!source.originalImage && parent?.source.originalImage) source = { ...source, originalImage: parent.source.originalImage };
        const entry = { ...clip, parent: parent?.id ?? null, source };
        values[clipsKey] = [...clips, entry].slice(-256);
        await writeState(values, remember);
        return timelineClip(remember ? entry : withoutOriginalImage(entry));
      });
    },
    savedImageInputPolicy() {
      return serialize(async () => ({
        revision: (await readState())[inputsRevisionKey] ?? 0,
        rememberInputs: await remembersInputs(),
      }));
    },
    async savedImages() {
      const images = imageHistory(await readState());
      return await remembersInputs() ? images : images.map(withoutSavedInputs);
    },
    clearSavedImages(ids) {
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && jobId.test(id))) throw new InputError("Invalid recent save IDs.");
      return serialize(async () => {
        const values = await readState();
        const remove = new Set(ids);
        values[imagesKey] = imageHistory(values).filter(({ id }) => !remove.has(id));
        await writeState(values, await remembersInputs());
      });
    },
    archiveImage({ inputsRevision, ...entry }) {
      return serialize(async () => {
        const values = await readState();
        const previous = imageHistory(values);
        const remember = await remembersInputs();
        const existing = previous.find(({ id }) => id === entry.id);
        if (existing) return remember ? existing : withoutSavedInputs(existing);
        // Unversioned ComfyUI captures can predate a privacy reset.
        const keepInputs = remember && inputsRevision === (values[inputsRevisionKey] ?? 0);
        const saved = keepInputs ? entry : withoutSavedInputs(entry);
        const images = [saved, ...previous].sort((a, b) => b.savedAt - a.savedAt).slice(0, savedImageLimit);
        if (!images.includes(saved)) return null;
        values[imagesKey] = images;
        if (Array.isArray(values[jobsKey])) values[jobsKey] = values[jobsKey].filter(({ id }) => id !== saved.id);
        if (values[sessionKeys[2]] === saved.id) delete values[sessionKeys[2]];
        await writeState(values, remember);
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
    disableInputs(saveSettings) {
      return serialize(async () => {
        draftVersion++;
        const values = await readState();
        values[inputsRevisionKey] = randomUUID();
        await writeState(values, false);
        if (await draftDirectory()) await Promise.all(Object.keys(draftLimits).map(removeDraft));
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
      if (await remembersInputs() && await draftDirectory()) {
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
      const version = draftVersion;
      if (request.headers["content-type"] !== "application/octet-stream") throw new InputError("Expected workspace draft data.", 415);
      const limit = draftLimits[key] + metadataLimit;
      const tooLarge = () => new InputError("This draft input is too large.", 413);
      if (Number(request.headers["content-length"]) > limit) throw tooLarge();
      if (!await remembersInputs()) return;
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
          if (version === draftVersion && await remembersInputs()) await rename(temporary, path);
        });
      } finally { await unlink(temporary).catch(() => {}); }
    },
  };
}
