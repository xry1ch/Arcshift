import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstat, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { portableComfyPaths } from "./start.mjs";
import { storageDirectory, storagePath } from "./onboarding-storage.mjs";
import { InputError, text } from "./workflow.mjs";

const imageFormat = /\.(?:png|jpe?g|jfif|webp|gif|bmp|tiff?|avif|apng|ico|hei[cf]|hif|jp2|j2k|jxl|ppm|pgm|pbm|psd|dds|tga|pcx|qoi|exr)$/i;
const invalidPart = /[<>:"\\|?*\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const absent = (error) => ["ENOENT", "ENOTDIR"].includes(error.code);
const fileInfo = (path) => lstat(path, { bigint: true }).catch((error) => { if (!absent(error)) throw error; });
const revision = (info) => [info.mtimeNs, info.ctimeNs, info.size].map((value) => value.toString(16)).join("-");
const legacyRoot = "pasted";

export function libraryImageName(value) {
  text(value, "Library image", 1000);
  if (!value.includes("/") || !imageFormat.test(value) || value.split("/").some((part) => !part || invalidPart.test(part))) {
    throw new InputError("Select an image from Image Library.");
  }
  return value;
}

async function openExplorer(path) {
  if (process.platform !== "win32") throw new InputError("Opening the library folder requires Windows.");
  const explorer = spawn(join(process.env.SystemRoot || "C:\\Windows", "explorer.exe"), [path], { detached: true, stdio: "ignore" });
  try { await once(explorer, "spawn"); }
  catch { throw new InputError("Could not open the library folder in File Explorer.", 502); }
  explorer.unref();
}

export function thumbnailWorker(paths) {
  let process, nextId = 0;
  const pending = new Map();
  const unavailable = () => new InputError("Could not start the Image Library thumbnail worker.", 502);

  function settle(id, error, bytes) {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id); clearTimeout(request.timeout);
    if (error) request.reject(error); else request.resolve(bytes);
  }

  function stop(child) {
    if (child !== process) return;
    process = undefined;
    for (const id of pending.keys()) settle(id, unavailable());
    child?.kill();
  }

  function start({ python, directory }) {
    const script = fileURLToPath(new URL("./image-library-thumbnail.py", import.meta.url));
    const child = spawn(python, ["-s", "-u", "-X", "utf8", script], { cwd: directory, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    child.on("error", () => stop(child));
    child.on("exit", () => stop(child));
    child.stdin.on("error", () => stop(child));
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        const { id, image } = JSON.parse(line);
        settle(id, image ? null : new InputError("Could not decode this library image.", 422), image && Buffer.from(image, "base64"));
      } catch { stop(child); }
    });
    return child;
  }

  async function encode(source) {
    const config = await paths();
    if (pending.size >= 32) throw new InputError("Image Library is busy. Refresh to retry.", 503);
    const child = process ||= start(config);
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => stop(child), 30_000);
      pending.set(id, { resolve, reject, timeout });
      child.stdin.write(`${JSON.stringify({ id, ...source })}\n`);
    });
  }

  return {
    encode: path => encode({ path }),
    encodeCover: coverData => encode({ coverData }),
    close() { stop(process); },
  };
}

export function createImageLibrary({ directory, galleryFolder = "", openFolder = openExplorer, thumbnail, resolvePaths = portableComfyPaths, folderOptions } = {}) {
  const gallery = storagePath(galleryFolder, "Image Library folder") || legacyRoot;
  const override = directory ? resolve(directory) : null;
  let portablePaths, cachedCatalog, scanning, catalogRevision = 0, cacheSize = 0;
  const cache = new Map(), decoding = new Map();
  const cacheLimit = 32 * 1024 * 1024;
  const paths = () => portablePaths ||= resolvePaths().catch(() => {
    const portable = fileURLToPath(new URL("../../", import.meta.url));
    return { python: join(portable, "python_embeded", "python.exe"), input: join(portable, "ComfyUI", "input"), directory: portable };
  });
  const worker = thumbnailWorker(paths);
  const encode = thumbnail ?? worker.encode;

  async function folderPath(folder = "", scope = gallery) {
    const name = folder === "*" ? "" : storagePath(folder, "Library folder");
    const root = override && scope === legacyRoot ? basename(override) : scope;
    const input = override ? dirname(override) : (await paths()).input;
    return storageDirectory(input, [root, name].filter(Boolean).join("/"), folderOptions);
  }

  async function availableFolder(folder, scope) {
    const path = await folderPath(folder, scope);
    if (!path) throw new InputError("The selected Image Library folder is unavailable.", 404);
    return path;
  }

  async function image(name) {
    libraryImageName(name);
    const normalize = (value) => process.platform === "win32" ? value.toLowerCase() : value;
    const scope = [gallery, legacyRoot].find((root) => normalize(name).startsWith(`${normalize(root)}/`));
    if (!scope) throw new InputError("Select an image from Image Library.");
    const parts = name.slice(scope.length + 1).split("/");
    const filename = parts.pop();
    const folder = await availableFolder(parts.join("/"), scope);
    const path = join(folder, filename), info = await fileInfo(path);
    if (!info?.isFile()) throw new InputError("This library image is unavailable. Refresh Image Library.", 404);
    return { path, version: revision(info) };
  }

  async function scan() {
    const base = await folderPath(), folders = [""], files = [];
    async function walk(path, folder) {
      const entries = await readdir(path, { withFileTypes: true }).catch((error) => {
        if (absent(error)) return [];
        throw error;
      });
      const images = [];
      for (const entry of entries) {
        if (invalidPart.test(entry.name)) continue;
        const child = join(path, entry.name);
        const name = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!(await fileInfo(child))?.isDirectory()) continue;
          folders.push(name);
          await walk(child, name);
        } else if (entry.isFile() && imageFormat.test(name)) images.push({ child, name });
      }
      for (let offset = 0; offset < images.length; offset += 64) {
        await Promise.all(images.slice(offset, offset + 64).map(async ({ child, name }) => {
          const info = await fileInfo(child);
          if (info?.isFile()) files.push({ name: `${gallery}/${name}`, version: revision(info), date: info.birthtimeNs > info.mtimeNs ? info.birthtimeNs : info.mtimeNs });
        }));
      }
    }
    if (base) await walk(base, "");
    files.sort((a, b) => a.date === b.date ? a.name.localeCompare(b.name) : a.date > b.date ? -1 : 1);
    folders.sort((a, b) => a.localeCompare(b));
    return { root: gallery, images: files.map(({ name }) => name), folders, versions: Object.fromEntries(files.map(({ name, version }) => [name, version])) };
  }

  const keyFor = ({ path, version }) => `${path}\0${version}`;
  function remember(key, bytes) {
    if (cache.has(key)) return;
    if (bytes.length > cacheLimit) return;
    while (cacheSize + bytes.length > cacheLimit) {
      const [old, value] = cache.entries().next().value;
      cache.delete(old); cacheSize -= value.length;
    }
    cache.set(key, bytes); cacheSize += bytes.length;
  }

  async function thumbnailFor(source) {
    const key = keyFor(source), cached = cache.get(key);
    if (cached) { cache.delete(key); cache.set(key, cached); return cached; }
    if (!decoding.has(key)) {
      const request = Promise.resolve().then(() => encode(source.path)).then((bytes) => { remember(key, bytes); return bytes; });
      decoding.set(key, request);
    }
    try { return await decoding.get(key); }
    finally { decoding.delete(key); }
  }

  return {
    async catalog(force) {
      if (!force && cachedCatalog?.until > Date.now()) return cachedCatalog.value;
      const version = catalogRevision;
      if (scanning?.version === version) return scanning.promise;
      const promise = scan().then((value) => {
        if (catalogRevision === version) cachedCatalog = { until: Date.now() + 3000, value };
        return value;
      }).finally(() => { if (scanning?.version === version) scanning = null; });
      scanning = { version, promise };
      return promise;
    },
    image,
    thumbnail: thumbnailFor,
    async outputThumbnail({ filename, subfolder }) {
      if (typeof filename !== "string" || !imageFormat.test(filename) || invalidPart.test(filename) || filename.includes("/")) {
        throw new InputError("Invalid saved image reference.", 404);
      }
      const { output } = await paths();
      if (!output) throw new InputError("The ComfyUI output folder is unavailable.", 404);
      const folder = await storageDirectory(output, storagePath(subfolder, "Output folder"), folderOptions);
      const path = join(folder, filename), info = await fileInfo(path);
      if (!info?.isFile()) throw new InputError("This saved image is no longer available.", 404);
      return thumbnailFor({ path, version: revision(info) });
    },
    async save(folder, bytes) {
      if (bytes.length < 33 || bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a") throw new InputError("Upload a PNG image.");
      folder = folder === "*" ? "" : storagePath(folder, "Library folder");
      const path = await availableFolder(folder);
      const filename = `clipboard_${new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "_")}_${randomUUID()}.png`;
      const target = join(path, filename), partial = `${target}.partial`;
      await writeFile(partial, bytes, { flag: "wx" });
      try {
        const preview = await encode(partial);
        await rename(partial, target);
        const source = { path: target, version: revision(await fileInfo(target)) };
        remember(keyFor(source), preview);
      } finally { await unlink(partial).catch(() => {}); }
      cachedCatalog = null;
      catalogRevision++;
      return libraryImageName([gallery, folder, filename].filter(Boolean).join("/"));
    },
    async open(folder) { await openFolder(await availableFolder(folder)); },
    close() { worker.close(); },
  };
}
