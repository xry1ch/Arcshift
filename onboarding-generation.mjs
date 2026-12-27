import { lstat, opendir, readlink, statfs } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { GENERATION_PACKS, isExactModelFile, isRecommendedFile, matchesModelFile, modelPathKey } from "./onboarding-model-sources.mjs";

const modelFolders = {
  diffusion_models: { directories: ["diffusion_models", "unet"], catalog: "models" },
  text_encoders: { directories: ["text_encoders", "clip"], catalog: "textEncoders" },
  vae: { directories: ["vae"], catalog: "vaes" },
  loras: { directories: ["loras"], catalog: "loras" },
  checkpoints: { directories: ["checkpoints"], catalog: "checkpoints" },
};
const fileInfo = (path) => lstat(path).catch(() => null);
const bytes = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const label = (value) => typeof value === "string" && value.trim() ? value.trim() : null;

function localRoot(path) {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) return null;
  if (process.platform === "win32" && !/^[a-y]:[\\/]/i.test(path)) return null;
  const resolved = resolve(path);
  return /^(?:\\\\[?.]\\)?z:/i.test(resolved) ? null : resolved;
}

async function ordinaryDirectory(path, allowMissing = false) {
  const root = localRoot(path);
  if (!root) return null;
  const parents = [root];
  while (dirname(parents.at(-1)) !== parents.at(-1)) parents.push(dirname(parents.at(-1)));
  let accessible = null;
  for (const directory of parents.reverse()) {
    const info = await fileInfo(directory);
    if (!info) return allowMissing ? accessible : null;
    if (!info.isDirectory()) return null;
    accessible = directory;
  }
  return accessible;
}

export async function modelsRoot(path) {
  const root = localRoot(path);
  if (!root || !await ordinaryDirectory(dirname(root))) return null;
  const info = await fileInfo(root);
  if (info?.isDirectory()) return root;
  if (!info?.isSymbolicLink()) return null;
  const target = await readlink(root).catch(() => null);
  if (!target || ((isAbsolute(target) || /^[a-z]:/i.test(target)) && !localRoot(target))) return null;
  // Only the models root may be linked. Validate its target before traversing it.
  return ordinaryDirectory(resolve(dirname(root), target));
}

export async function setupHardware(stats, modelsDirectory) {
  const system = stats?.system;
  const devices = Array.isArray(stats?.devices) ? stats.devices : [];
  const adapter = devices
    .filter((device) => label(device?.name) && !/^cpu\b/i.test(device.type || device.name))
    .sort((a, b) => (bytes(b.vram_total) ?? 0) - (bytes(a.vram_total) ?? 0))[0];
  const gpu = label(adapter?.name?.replace(/^(?:cuda|xpu|mps|directml|privateuseone):\d+\s+/i, "")
    .replace(/\s+:\s*(?:cudaMallocAsync|native)$/i, ""));
  const directory = await modelsRoot(modelsDirectory) || await ordinaryDirectory(modelsDirectory, true);
  const space = directory ? await statfs(directory, { bigint: true }).catch(() => null) : null;
  return {
    gpu,
    vram: bytes(adapter?.vram_total),
    ram: bytes(system?.ram_total) ?? bytes(totalmem()),
    cpu: label(system?.cpu_name) ?? label(cpus()[0]?.model),
    disk: space ? bytes(Number(space.bavail * space.bsize)) : null,
  };
}

function modelPath(name) {
  if (typeof name !== "string" || /[<>:"|?*\0]/.test(name)) return null;
  const parts = name.split(/[\\/]/);
  return parts.some((part) => !part || /[. ]$/.test(part)) ? null : parts.join("/");
}

async function exactModelPath(directory, packId, file) {
  const files = [file.filename, ...(file.aliases || [])].map(modelPath).filter((name) => name && matchesModelFile(packId, file, name));
  for (const name of files) {
    for (const folder of modelFolders[file.folder].directories) {
      const path = join(directory, folder, ...name.split("/"));
      if (!await ordinaryDirectory(dirname(path))) continue;
      const info = await fileInfo(path);
      if (info?.isFile() && info.size > 0) return name;
    }
  }
  return null;
}

async function nearbyModels(root, type, matches) {
  const results = [];
  let remaining = 6000;
  async function visit(base, directory, depth) {
    if (remaining <= 0 || !(await fileInfo(directory))?.isDirectory()) return;
    const entries = await opendir(directory).catch(() => null);
    if (!entries) return;
    for await (const entry of entries) {
      if (--remaining < 0) break;
      const path = join(directory, entry.name);
      if (entry.isDirectory() && depth > 0) await visit(base, path, depth - 1);
      if (!entry.isFile()) continue;
      const name = modelPath(relative(base, path));
      if (name && matches(name)) {
        const info = await fileInfo(path);
        if (info?.isFile() && info.size > 0) results.push(name);
      }
    }
  }
  for (const folder of modelFolders[type].directories) {
    const path = join(root, folder);
    await visit(path, path, 4);
  }
  return results;
}

export async function setupLoraDirectories(modelsDirectory) {
  const root = await modelsRoot(modelsDirectory);
  if (!root) return [];
  const directory = join(root, "loras");
  if (!(await fileInfo(directory))?.isDirectory()) return [];
  const entries = await opendir(directory).catch(() => null);
  if (!entries) return [];
  const folders = [];
  for await (const entry of entries) {
    if (entry.isDirectory() && modelPath(entry.name)) folders.push(entry.name);
  }
  return folders;
}

export async function setupGenerationModels(modelsDirectory, catalog, locate = false, packs = GENERATION_PACKS) {
  const directory = await modelsRoot(modelsDirectory);
  const candidates = Object.fromEntries(Object.entries(modelFolders).map(([folder, { catalog: key }]) =>
    [folder, Array.isArray(catalog?.[key]) ? catalog[key].map(modelPath).filter(Boolean) : []]));
  if (directory && locate) {
    const files = packs.flatMap(({ id, files }) => files.map((file) => ({ packId: id, file })));
    await Promise.all(Object.keys(candidates).map(async (type) => {
      const required = files.filter(({ file }) => file.folder === type);
      if (required.length) candidates[type].push(...await nearbyModels(directory, type,
        (name) => required.some(({ packId, file }) => matchesModelFile(packId, file, name, catalog?.families))));
    }));
  }

  return Promise.all(packs.map(async (pack) => ({
    ...pack,
    files: await Promise.all(pack.files.map(async (file) => {
      const available = candidates[file.folder];
      const exact = available.find((name) => isExactModelFile(file, name));
      const local = !exact && directory && await exactModelPath(directory, pack.id, file);
      const location = exact || available.find((name) => isRecommendedFile(file, name))
        || local || available.find((name) => matchesModelFile(pack.id, file, name, catalog?.families)) || null;
      const listed = catalog?.[modelFolders[file.folder].catalog];
      const needsRefresh = pack.workspaces && location && Array.isArray(listed) &&
        !listed.some((name) => typeof name === "string" && modelPathKey(name) === modelPathKey(location));
      return { ...file, installed: Boolean(location && isRecommendedFile(file, location)), location, ...(needsRefresh && { needsRefresh }) };
    })),
  })));
}
