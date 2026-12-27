import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, statfs, unlink } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { modelsRoot } from "./onboarding-generation.mjs";
import { InputError } from "./workflow.mjs";

const folders = new Set(["diffusion_models", "text_encoders", "vae", "loras", "checkpoints"]);
const hub = "huggingface.co";
// Hugging Face's published download hosts and its legacy LFS/Xet bridges.
const downloadHosts = new Set([
  hub, "cdn-lfs.huggingface.co", "cdn-lfs.hf.co", "cdn-lfs-us-1.hf.co", "cdn-lfs-eu-1.hf.co",
  "us.aws.cdn.hf.co", "us.gcp.cdn.hf.co", "cas-bridge.xethub.hf.co",
  "cas-server.xethub.hf.co", "cas-server.xethub-eu.hf.co", "transfer.xethub.hf.co", "transfer.xethub-eu.hf.co",
]);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function isDownloadHost(url) {
  return url.protocol === "https:" && !url.port && !url.username && !url.password && downloadHosts.has(url.hostname);
}

async function fetchModel(file, fetchFile, signal) {
  let url = new URL(file.sourceUrl);
  const token = file.requiresAuthentication && process.env.HF_TOKEN?.trim();
  const blob = /^(\/[^/]+\/[^/]+)\/blob\/(.+)$/.exec(url.pathname);
  if (!isDownloadHost(url) || url.hostname !== hub || !blob) throw new InputError("The model source is not a supported Hugging Face file.");
  url.pathname = `${blob[1]}/resolve/${blob[2]}`;
  for (let hop = 0; hop < 6; hop++) {
    if (!isDownloadHost(url)) throw new InputError("Hugging Face redirected to an unsupported download host.");
    const headers = token && url.hostname === hub ? { Authorization: `Bearer ${token}` } : undefined;
    const response = await fetchFile(url, { signal, redirect: "manual", headers });
    const location = response.headers.get("location");
    if (redirectStatuses.has(response.status) && location) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (response.status === 200 && response.body && !/^(?:text\/|application\/json)/i.test(response.headers.get("content-type") || "")) {
      return response.body;
    }
    await response.body?.cancel();
    if ([401, 403].includes(response.status)) {
      throw new InputError(file.requiresAuthentication
        ? "Accept the terms on Hugging Face and launch Arcshift with an HF_TOKEN that has access, or download from the source."
        : "Hugging Face could not authorize this transfer. Open its source or retry.");
    }
    throw new InputError(`Hugging Face could not provide the model file (HTTP ${response.status}).`);
  }
  throw new InputError("Hugging Face returned too many redirects.");
}

async function fileInfo(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

async function destination(root, file, create = false) {
  const parts = file.filename.split(/[\\/]/);
  if (!folders.has(file.folder) || parts.some((name) =>
    !name || /[<>:"|?*\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))) {
    throw new InputError("The model has an invalid destination.");
  }
  if (await modelsRoot(root) !== root) throw new InputError("The configured models folder changed during setup.");
  const name = parts.pop();
  let parent = root;
  for (const part of [file.folder, ...parts]) {
    parent = join(parent, part);
    let info = await fileInfo(parent);
    if (!info && create) {
      await mkdir(parent).catch((error) => { if (error.code !== "EEXIST") throw error; });
      info = await fileInfo(parent);
    }
    if (!info?.isDirectory()) throw new InputError("Choose a model folder without linked subfolders.");
  }
  return { parent, target: join(parent, name) };
}

function downloadFailure(error) {
  if (error instanceof InputError) return error.message;
  if (error.name === "AbortError") return "The download stopped. Try again to restart it.";
  if (error.code === "ENOSPC") return "There is not enough space in the models folder.";
  if (["EACCES", "EPERM", "EROFS"].includes(error.code)) return "Arcshift could not write to the models folder. Check its permissions.";
  if (["ENOTSUP", "EOPNOTSUPP", "EXDEV"].includes(error.code)) return "The models drive does not support publishing the downloaded file atomically.";
  return "Could not download the model. Check your connection and try again.";
}

async function downloadModel(root, file, state, fetchFile, signal) {
  signal.throwIfAborted();
  const { parent, target } = await destination(root, file, true);
  const existing = await fileInfo(target);
  if (existing?.isFile() && existing.size > 0) return;
  if (existing) throw new InputError("A file already occupies the model destination.");
  const expected = Number.isSafeInteger(file.bytes) && file.bytes > 0 ? file.bytes : null;
  const space = expected && await statfs(parent, { bigint: true }).catch(() => null);
  if (space && BigInt(expected) > space.bavail * space.bsize) throw new InputError("There is not enough space in the models folder.");
  const partial = join(parent, `.arcshift-${randomUUID()}.part`);
  const handle = await open(partial, "wx");
  try {
    const source = await fetchModel(file, fetchFile, signal);
    let received = 0;
    const measure = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (expected && received > expected) return callback(new InputError("The downloaded file is larger than expected."));
        if (expected) state.progress = Math.min(99, Math.floor(100 * received / expected));
        callback(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(source), measure, handle.createWriteStream(), { signal });
    if (!received || (expected && received !== expected)) throw new InputError("The downloaded file is incomplete.");
    signal.throwIfAborted();
    await destination(root, file);
    // Publishing the hard link cannot replace a model added while the download was in flight.
    try { await link(partial, target); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      const current = await fileInfo(target);
      if (!current?.isFile() || !current.size) throw new InputError("A file already occupies the model destination.");
    }
  } finally {
    await handle.close();
    if (await destination(root, file).catch(() => null)) await unlink(partial).catch(() => {});
  }
}

export function createOnboardingDownloads({ fetchFile = globalThis.fetch } = {}) {
  const states = new Map(), controller = new AbortController();
  let queue = Promise.resolve();
  return {
    async start(directory, files) {
      const root = await modelsRoot(directory);
      if (!root) throw new InputError("The configured models folder is unavailable on this computer.");
      controller.signal.throwIfAborted();
      for (const file of files) {
        const status = states.get(file.id)?.downloadStatus;
        if (status === "queued" || status === "downloading") continue;
        const state = { downloadStatus: "queued", progress: 0 };
        states.set(file.id, state);
        queue = queue.then(async () => {
          state.downloadStatus = "downloading";
          try {
            await downloadModel(root, file, state, fetchFile, controller.signal);
            Object.assign(state, { downloadStatus: "complete", progress: 100 });
          } catch (error) {
            Object.assign(state, { downloadStatus: "failed", downloadError: downloadFailure(error) });
            delete state.progress;
          }
        });
      }
    },
    get(id) { return states.get(id); },
    async close() {
      controller.abort();
      await queue;
    },
  };
}
