import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { civitaiByHash } from "./civitai.mjs";
import { thumbnailWorker } from "./image-library.mjs";
import { loraPath } from "./lora-library.mjs";
import { storageDirectory } from "./onboarding-storage.mjs";
import { ordinaryDirectory } from "./workspace-store.mjs";

async function collect(root, folder, files, signal) {
  for (const item of await readdir(join(root, folder), { withFileTypes: true })) {
    signal.throwIfAborted();
    const name = folder + item.name;
    if (item.isDirectory()) await collect(root, name + "/", files, signal);
    if (item.isFile()) {
      try { files.push(loraPath(name)); }
      catch { /* Ignore sidecars and unsupported names. */ }
    }
  }
}

async function revision(path) {
  const stat = await lstat(path, { bigint: true });
  if (stat.isFile() && stat.size) return `${stat.size}-${stat.mtimeNs}-${stat.ctimeNs}`;
}

async function sha256(path, signal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal, highWaterMark: 1024 * 1024 })) hash.update(chunk);
  return hash.digest("hex");
}

async function readCache(file) {
  try {
    if ((await lstat(file)).isFile()) {
      const cache = JSON.parse(await readFile(file, "utf8"));
      if (cache && typeof cache === "object" && !Array.isArray(cache)) return cache;
    }
  } catch { /* Missing or invalid cache. */ }
  return {};
}

async function saveCache(file, cache) {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify(cache), { flag: "wx" });
    await rename(temp, file);
  } finally { await unlink(temp).catch(() => {}); }
}

export async function scanLoras({ paths, directory, library, request, signal, status }) {
  const models = paths?.models && await storageDirectory(paths.models);
  const root = models && await storageDirectory(join(models, "loras"));
  if (!root) throw new Error("LoRA directory unavailable.");
  const files = [];
  await collect(root, "", files, signal);
  status.total = files.length;
  const entries = await library.read();
  await ordinaryDirectory(directory, true);
  const file = join(directory, "lora-civitai-cache.json");
  const cache = await readCache(file);
  const worker = thumbnailWorker(async () => paths);
  signal.addEventListener("abort", worker.close, { once: true });
  let dirty = 0, nextRequest = 0;
  try {
    for (const name of files) {
      signal.throwIfAborted();
      const key = name.toLowerCase(), entry = entries[key] ?? {};
      const path = join(root, name);
      try {
        if (entry.url && entry.cover && entry.triggerWords) continue;
        const stamp = await revision(path);
        const cached = cache[key];
        if (!stamp || (cached?.stamp === stamp && (!cached.retry || cached.retry > Date.now()))) continue;
        const hash = await sha256(path, signal);
        if (stamp !== await revision(path)) continue;
        if (nextRequest > Date.now()) await delay(nextRequest - Date.now(), null, { signal });
        signal.throwIfAborted();
        const details = await civitaiByHash(hash, !entry.cover, request, signal).catch(() => {
          status.failed = true;
        });
        if (status.failed) break;
        nextRequest = Date.now() + 300;
        if (details) {
          let cover;
          if (details.cover && !signal.aborted) {
            const jpeg = await worker.encodeCover(details.cover.data).catch(() => null);
            if (jpeg) cover = "data:image/jpeg;base64," + jpeg.toString("base64");
          }
          signal.throwIfAborted();
          if (stamp !== await revision(path)) continue;
          const result = await library.update({ action: "save", name, url: details.url, triggerWords: details.triggerWords, cover }, entry);
          if (result.entry) status.updated++;
          if (!entry.cover && details.count && !cover) { status.errors++; continue; }
        }
        cache[key] = details ? { stamp } : { stamp, retry: Date.now() + 7 * 86400000 };
        dirty++;
      } catch {
        signal.throwIfAborted();
        status.errors++;
      } finally { status.checked++; }
      if (dirty >= 20) { await saveCache(file, cache); dirty = 0; }
    }
  } finally {
    signal.removeEventListener("abort", worker.close);
    worker.close();
    if (dirty) await saveCache(file, cache);
  }
}
