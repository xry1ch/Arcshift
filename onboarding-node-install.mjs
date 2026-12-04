import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { InputError } from "./workflow.mjs";

const exec = promisify(execFile);

// These exact archives are published and active in Comfy Registry.
const sources = [
  ["comfyui-krea2-conditioning", "Krea 2 Conditioning Control", "huwhitememes", "1.0.2", "huwhitememes/comfyui-krea2-conditioning", 6607278, "f2493190f17f12d92e1fb12081fe32e2540c3138568ff4c3b594c3268d7cd3c6", ["ComfyUI-ConditioningKrea2Rebalance"]],
  ["rgthree-comfy", "rgthree", "rgthree", "1.0.2608210019", "rgthree/rgthree-comfy", 4061153, "0f33b2f093d085aac837fd89d320bedda6ffedd1f7d245b734e3697641e5726d", []],
  ["YANC_LMStudio", "YANC LM Studio", "alatentplace", "1.2.0", "ALatentPlace/YANC_LMStudio", 7381, "f05efab308182f417df536345f4461c650422f35469f531d5c6ca53e9758d215", []],
  ["plaguekind-nodes", "PlagueKind Nodes", "plaguekind", "1.5.6", "PlagueKind/ComfyUI-PlagueKind-Nodes", 177821, "70c1dec133ad48e7611cba9c71e98e5349cae67a310c742cb8fa489874bbb2d7", ["ComfyUI-PlagueKind-Nodes"]],
  ["comfyui-kjnodes", "KJNodes", "kijai", "1.5.0", "kijai/ComfyUI-KJNodes", 1102873, "a7a41da994ecd1fa4327a6a41f0df54c743132d2db21f620890ff6570982a39e", []],
  ["ComfyUI-MiniMaxH3Mod", "MiniMax H3 RefMod", "luisacaotica", "0.2.7", "Luisacaotica/ComfyUI-MiniMaxH3Mod", 27067090, "4838f7ab5fa81e570d6bb50a06a82e8acedf5bd344406d93a3b51f9d9dafa9bc", []],
  ["seedvr2_videoupscaler", "SeedVR2 Video Upscaler", "ainvfx", "2.5.24", "numz/ComfyUI-SeedVR2_VideoUpscaler", 4835757, "a5d5e93aead0ad901fbbe362078f84910425f81c5ef976b7f5c0c48265a7bb81", ["ComfyUI-SeedVR2_VideoUpscaler"]],
];

export const NODE_PACKAGE_SOURCES = Object.freeze(Object.fromEntries(sources.map(([id, name, publisher, version, repository, bytes, sha256, aliases]) => [
  id, Object.freeze({ id, name, version, bytes, sha256, aliases: Object.freeze(aliases),
    sourceUrl: "https://github.com/" + repository,
    registryUrl: "https://registry.comfy.org/nodes/" + id,
    archiveUrl: "https://cdn.comfy.org/" + publisher + "/" + id + "/" + version + "/node.zip",
  }),
])));

const unzip = String.raw`
from pathlib import Path
import re
import stat
import sys
import zipfile

with zipfile.ZipFile(sys.argv[1]) as archive:
    entries = archive.infolist()
    if "__init__.py" not in archive.namelist() or len(entries) > 4000 or sum(e.file_size for e in entries) > 64 * 1024**2:
        raise ValueError("Invalid node package")
    seen = set()
    for entry in entries:
        name = entry.filename.rstrip("/")
        if name.casefold() in seen or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFDIR, stat.S_IFREG):
            raise ValueError("Invalid archive entry")
        for part in name.split("/"):
            if not part or part.endswith((".", " ")) or re.search(r'[<>:"\\|?*\x00-\x1f]', part) or re.match(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)", part, re.I):
                raise ValueError("Invalid archive path")
        seen.add(name.casefold())
    archive.extractall(Path(sys.argv[2]))
`;

async function info(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

function absoluteLocal(path) {
  return typeof path === "string" && isAbsolute(path)
    && (process.platform !== "win32" || /^[a-y]:[\\/]/i.test(path));
}

async function ordinaryDirectory(path) {
  const parent = dirname(path);
  if (parent !== path) await ordinaryDirectory(parent);
  if (!(await info(path))?.isDirectory()) throw new InputError("Choose local ComfyUI folders without symbolic links.");
}

async function paths(installation) {
  const { directory, python, customNodesDirectory } = installation || {};
  if (!absoluteLocal(directory) || !absoluteLocal(python)) throw new InputError("Choose a local ComfyUI Portable installation first.");
  const executable = join(directory, "python_embeded", "python.exe");
  if (resolve(python).toLowerCase() !== resolve(executable).toLowerCase()) {
    throw new InputError("The chosen installation does not use ComfyUI's embedded Python.");
  }
  await ordinaryDirectory(dirname(executable));
  if (!(await info(executable))?.isFile()) throw new InputError("ComfyUI's embedded Python is unavailable.");
  const root = customNodesDirectory ?? join(directory, "ComfyUI", "custom_nodes");
  if (!absoluteLocal(root) || basename(resolve(root)).toLowerCase() !== "custom_nodes") {
    throw new InputError("ComfyUI's custom nodes folder is unavailable.");
  }
  const normalized = resolve(root);
  await ordinaryDirectory(dirname(normalized));
  await mkdir(normalized).catch((error) => { if (error.code !== "EEXIST") throw error; });
  await ordinaryDirectory(normalized);
  return { executable, root: normalized };
}

function existingPack(pack, entries) {
  const names = [pack.id, ...pack.aliases].map((name) => name.toLowerCase());
  return entries.some((entry) => names.some((name) => entry === name || entry === name + ".disabled"
    || entry === name + "-main" || entry === name + "-master" || entry === name + "-" + pack.version));
}

async function readArchive(pack, fetchFile, signal) {
  const response = await fetchFile(new URL(pack.archiveUrl), { redirect: "error", signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new InputError("Comfy Registry could not supply this version (HTTP " + response.status + ").");
  }
  const reader = response.body.getReader(), chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > pack.bytes) throw new InputError("The downloaded node archive has an unexpected size.");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = Buffer.concat(chunks, length);
  if (length !== pack.bytes || createHash("sha256").update(bytes).digest("hex") !== pack.sha256) {
    throw new InputError("The node archive did not match the published version.");
  }
  return bytes;
}

async function installRequirements(packageDirectory, staging, runPython) {
  const path = join(packageDirectory, "requirements.txt");
  if (!(await info(path))?.isFile()) return;
  const requirements = (await readFile(path, "utf8")).split(/\r?\n/).map((line) => line.split("#", 1)[0].trim()).filter(Boolean);
  if (!requirements.length) return;
  if (requirements.some((item) => !/^[a-z0-9_.-]+(?:[<>=!~]+[a-z0-9+_.-]+)?$/i.test(item))) {
    throw new InputError("This node release needs a Python dependency that Arcshift cannot install.");
  }
  try {
    const pip = ["-m", "pip", "--isolated", "--disable-pip-version-check"];
    const { stdout } = await runPython([...pip, "list", "--format=json"]);
    const constraints = JSON.parse(stdout).filter(({ name, version }) => /^[a-z0-9_.-]+$/i.test(name)
      && /^[a-z0-9+_.!-]+$/i.test(version)).map(({ name, version }) => name + "==" + version);
    // Keep dependency resolution from upgrading packages in the shared Portable environment.
    const constraintFile = join(staging, "installed-versions.txt");
    await writeFile(constraintFile, constraints.join("\n"), { flag: "wx" });
    await runPython([...pip, "install", "--no-user", "--no-input", "--no-cache-dir", "--only-binary=:all:",
      "--index-url", "https://pypi.org/simple", "--timeout", "20", "--retries", "1",
      "--constraint", constraintFile, ...requirements], 10 * 60_000);
  } catch {
    throw new InputError("Could not install this node's Python dependencies while preserving the installed packages. Check its setup instructions.");
  }
}

async function installPack(root, executable, pack, fetchFile, execute, signal) {
  await ordinaryDirectory(root);
  const target = join(root, pack.id);
  if (existingPack(pack, (await readdir(root)).map((name) => name.toLowerCase()))) return "present";
  // A directory beside custom_nodes keeps ComfyUI from importing a partially installed package.
  const staging = await mkdtemp(join(dirname(root), ".arcshift-nodes-"));
  const packageDirectory = join(staging, "package"), archive = join(staging, "node.zip");
  try {
    const bytes = await readArchive(pack, fetchFile, AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(90_000)]));
    await ordinaryDirectory(staging);
    await writeFile(archive, bytes, { flag: "wx" });
    const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => !/^(?:PYTHON|PIP_|VIRTUAL_ENV|CONDA)/i.test(key)
      && !/(?:^|[;="'\s])z:[\\/]/i.test(value)));
    Object.assign(env, { PIP_CONFIG_FILE: process.platform === "win32" ? "nul" : "/dev/null", TEMP: staging, TMP: staging, TMPDIR: staging });
    const runPython = (args, timeout = 45_000) => execute(executable, ["-I", "-B", ...args], {
      cwd: staging, env, timeout, signal, windowsHide: true, maxBuffer: 1024 * 1024,
    });
    try { await runPython(["-c", unzip, archive, packageDirectory]); }
    catch { throw new InputError("Could not unpack the verified node archive."); }
    if (!(await info(join(packageDirectory, "__init__.py")))?.isFile()) throw new InputError("The archive does not contain a ComfyUI node.");
    await installRequirements(packageDirectory, staging, runPython);
    signal?.throwIfAborted();
    await ordinaryDirectory(root);
    await ordinaryDirectory(packageDirectory);
    if (await info(target)) return "present";
    // On Windows a directory rename cannot replace an existing directory.
    try { await rename(packageDirectory, target); }
    catch (error) { if (await info(target)) return "present"; throw error; }
    return "installed";
  } finally {
    if (dirname(staging) === dirname(root) && basename(staging).startsWith(".arcshift-nodes-")
        && await ordinaryDirectory(staging).then(() => true, () => false)) {
      await rm(staging, { recursive: true, force: true });
    }
  }
}

export async function installNodePackages(installation, ids, { fetchFile = globalThis.fetch, execute = exec, signal } = {}) {
  if (process.platform !== "win32") throw new InputError("Arcshift installs nodes in Windows Portable.");
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== "string" || !Object.hasOwn(NODE_PACKAGE_SOURCES, id))) {
    throw new InputError("Choose a workflow node package to install.");
  }
  const { root, executable } = await paths(installation);
  const key = createHash("sha256").update(executable.toLowerCase()).digest("hex");
  const lock = createServer((socket) => socket.destroy());
  try { await once(lock.listen("\\\\.\\pipe\\framefield-nodes-" + key), "listening"); }
  catch (error) {
    if (error.code === "EADDRINUSE") throw new InputError("Arcshift is already installing nodes in this ComfyUI.", 409);
    throw error;
  }
  try {
    const results = [];
    for (const id of new Set(ids)) {
      signal?.throwIfAborted();
      try {
        const status = await installPack(root, executable, NODE_PACKAGE_SOURCES[id], fetchFile, execute, signal);
        results.push({ id, status });
      } catch (error) {
        results.push({ id, status: "failed", error: error instanceof InputError ? error.message
          : "Could not install this node. Check your connection and your ComfyUI folder permissions." });
      }
    }
    return results;
  } finally { await once(lock.close(), "close"); }
}
