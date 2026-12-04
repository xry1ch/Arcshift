import { spawn, execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, lstat, mkdir, mkdtemp, open, opendir, readFile, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { APP_ID, APP_NAME, APP_VERSION, SERVER_VERSION } from "./server-version.mjs";
import { STUDIO_MODEL_PATHS, STUDIO_REFMODS_DIRECTORY, checkUserRefmodDirectory } from "./refmod-library.mjs";
import { waitForProcessExit } from "./shutdown.mjs";
import { InputError } from "./workflow.mjs";

const appDirectory = dirname(fileURLToPath(import.meta.url));
const execute = promisify(execFile);
const installationFile = join(appDirectory, "User", "comfy-installation.json");
const comfyStats = (data) => typeof data?.system?.comfyui_version === "string";
function localUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Service addresses must be local HTTP URLs.");
  return url;
}
async function ready(url, name, matches) {
  let response;
  for (let attempt = 0; ; attempt++) {
    try { response = await fetch(url, { headers: { Connection: "close" }, signal: AbortSignal.timeout(2000), redirect: "error" }); break; }
    catch (error) {
      if (error.cause?.code === "ECONNREFUSED") return false;
      if (!attempt && ["ECONNRESET", "UND_ERR_SOCKET"].includes(error.cause?.code)) { await delay(100); continue; }
      throw new Error(`Cannot check ${name} at ${url.origin}: ${error.message}`);
    }
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !matches(data)) throw new Error(`The service at ${url.origin} did not identify itself as ${name}.`);
  return data;
}
async function waitReady(url, name, check, child, timeoutMs = 180_000, intervalMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const data = await ready(url, name, check);
    if (data) return data;
    if (child?.exitCode != null || child?.signalCode != null) throw new Error(`${name} exited before it was ready. Check its normal startup log.`);
    if (Date.now() >= deadline) throw new Error(`${name} did not become ready at ${url.origin} within ${Math.round(timeoutMs / 1000)} seconds. Check its normal startup log.`);
    await delay(intervalMs);
  }
}
export async function startServices({ comfyUrl, studioUrl, startComfy, startStudio, studioVersion, restartStudio, timeoutMs = 180_000, intervalMs = 1000 }) {
  const comfy = localUrl(comfyUrl), studio = localUrl(studioUrl);
  if (comfy.origin === studio.origin) throw new Error("Arcshift and ComfyUI must use different ports.");
  for (const [url, name, check, start] of [
    [new URL("/system_stats", comfy), "ComfyUI", comfyStats, startComfy],
    [new URL("/api/health", studio), APP_NAME, (data) => data?.app === APP_ID || data?.app === "workflow-studio", startStudio],
  ]) {
    if (!start) continue;
    const current = await ready(url, name, check);
    if (current) {
      if (name !== APP_NAME || !studioVersion || current.version === studioVersion) continue;
      if (!restartStudio) throw new Error("Arcshift is running an older server. Restart Arcshift to load the updated files.");
      console.log("Restarting the outdated Arcshift server…");
      await restartStudio();
    }
    console.log(`Starting ${name}…`);
    const data = await waitReady(url, name, check, await start(), timeoutMs, intervalMs);
    if (name === APP_NAME && studioVersion && data.version !== studioVersion) throw new Error("Arcshift did not load the updated server files.");
  }
}

export function isStudioProcess(info, serverPath) {
  const normalize = (value) => String(value || "").replaceAll(String.fromCharCode(92), "/");
  const path = normalize(serverPath).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const entry = /\s/.test(serverPath) ? `"${path}"` : `(?:"${path}"|${path})`;
  return info?.Name?.toLowerCase() === "node.exe" && new RegExp(`^(?:"[^"]+"|\\S+)\\s+${entry}(?:\\s|$)`, "i").test(normalize(info.CommandLine));
}

async function stopStudio(studioUrl) {
  const port = Number(new URL(studioUrl).port || 80), options = { windowsHide: true, timeout: 10_000 };
  const { stdout } = await execute("netstat.exe", ["-ano", "-p", "tcp"], options);
  const pattern = new RegExp(String.raw`^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::\]|\[::1\]):${port}\s+\S+\s+LISTENING\s+(\d+)\s*$`);
  const pids = [...new Set(stdout.split(/\r?\n/).map((line) => line.match(pattern)?.[1]).filter(Boolean))];
  if (!pids.length) return;
  if (pids.length !== 1) throw new Error("Could not identify the Arcshift server to restart. No process was stopped.");
  const pid = Number(pids[0]);
  const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const metadata = await execute(powershell, ["-NoProfile", "-NonInteractive", "-Command", `Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' | Select-Object Name,CommandLine | ConvertTo-Json -Compress`], options);
  if (!isStudioProcess(JSON.parse(metadata.stdout.trim()), join(appDirectory, "server.mjs"))) throw new Error("The listener could not be verified as this Arcshift server. No process was stopped.");
  try { process.kill(pid); } catch (error) { if (error.code !== "ESRCH") throw error; }
  await waitForProcessExit(pid, 5000, "Arcshift did not stop. ComfyUI has not been interrupted.");
}
function directoriesToRoot(start) {
  const directories = [];
  for (let directory = start;; directory = dirname(directory)) {
    directories.push(directory);
    if (dirname(directory) === directory) return directories;
  }
}

async function legacyPortableLauncher() {
  for (const directory of directoriesToRoot(appDirectory)) {
    const launcher = join(directory, "run_nvidia_gpu.bat");
    try { await access(launcher); return { launcher, directory }; } catch {}
  }
  return null;
}
export function comfyCommand(batch, directory) {
  const slash = String.fromCharCode(92);
  // shortcut: support batch setup commands if a customized launcher needs more than its Python command.
  for (const line of batch.split(/\r?\n/)) {
    const tokens = [...line.trim().replace(/^@/, "").matchAll(/"([^"]*)"|([^\s"]+)/g)].map((match) => match[1] ?? match[2]);
    if (tokens[0]?.toLowerCase() === "call") tokens.shift();
    if (["echo", "rem", "::"].includes(tokens[0]?.toLowerCase())) continue;
    if (!tokens.slice(1).some((token) => /(?:^|\/)ComfyUI\/main\.py$/i.test(token.replaceAll(slash, "/")))) continue;
    if (tokens.some((token) => /^[&|<>]/.test(token))) throw new Error("The portable launcher contains shell commands that Arcshift cannot launch directly.");
    const expand = (token) => token.replace(/%~dp0/ig, () => directory + sep).replace(/%([A-Z_][A-Z0-9_]*)%/ig, (value, key) => process.env[key] ?? value);
    let command = expand(tokens.shift());
    if (command.includes("/") || command.includes(slash)) command = resolve(directory, command);
    const args = tokens.filter((token) => token !== "%*").map(expand);
    if (!args.includes("--disable-auto-launch")) args.push("--disable-auto-launch");
    args.push("--extra-model-paths-config", STUDIO_MODEL_PATHS);
    return { command, args };
  }
  throw new Error("Could not find the ComfyUI/main.py command in run_nvidia_gpu.bat.");
}

const portableLaunchers = [
  "run_nvidia_gpu.bat", "run_amd_gpu_enable_dynamic_vram.bat", "run_amd_gpu.bat", "run_intel_gpu.bat", "run_cpu.bat",
];
const localDrivePath = (path) => typeof path === "string" && /^[a-y]:[\\/]/i.test(path) && !/[<>:"|?*\x00-\x1f]/.test(path.slice(2));
const samePath = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
const fileInfo = (path) => lstat(path).catch(() => null);

async function validatePortable(value) {
  const invalid = () => new InputError("Choose the ComfyUI Portable folder that contains ComfyUI, python_embeded and a supported launcher.");
  if (process.platform !== "win32") throw new InputError("Arcshift can start a ComfyUI Portable installation on Windows.");
  const path = typeof value === "string" ? value.trim().replace(/^"([^"]+)"$/, "$1") : "";
  if (!localDrivePath(path) || path.length > 1024) throw invalid();
  const resolved = resolve(path);
  for (const folder of directoriesToRoot(resolved).reverse()) {
    if (!(await fileInfo(folder))?.isDirectory()) throw invalid();
  }
  const directory = await realpath(resolved).catch(() => "");
  if (!localDrivePath(directory)) throw invalid();
  const pythonDirectory = join(directory, "python_embeded"), comfyDirectory = join(directory, "ComfyUI");
  for (const folder of [pythonDirectory, comfyDirectory]) if (!(await fileInfo(folder))?.isDirectory()) throw invalid();
  const python = join(pythonDirectory, "python.exe"), main = join(comfyDirectory, "main.py");
  for (const file of [python, main]) if (!(await fileInfo(file))?.isFile()) throw invalid();

  const folders = [directory];
  if ((await fileInfo(join(directory, "advanced")))?.isDirectory()) folders.push(join(directory, "advanced"));
  for (const folder of folders) {
    for (const name of portableLaunchers) {
      const launcher = join(folder, name), stat = await fileInfo(launcher);
      if (!stat?.isFile() || stat.size > 64 * 1024) continue;
      try {
        const { command, args } = comfyCommand(await readFile(launcher, "utf8"), directory);
        const script = args.findIndex((arg) => samePath(resolve(directory, arg), main));
        if (!samePath(command, python) || script < 0 || !args.slice(0, script).every((arg) => /^-(?:s|S|B|E|I|P|u|OO?)$/.test(arg))) continue;
        if (args.some((arg) => /(?:^|[=\s"'\\/])z:/i.test(arg))) continue;
        return { directory, launcher, command, args, configured: true };
      } catch { /* Continue to the next known launcher. */ }
    }
  }
  throw invalid();
}

async function portableLauncher({ required = true } = {}) {
  if (process.platform === "win32" && (await fileInfo(dirname(installationFile)))?.isDirectory() && (await fileInfo(installationFile))?.isFile()) {
    try {
      const { directory } = JSON.parse(await readFile(installationFile, "utf8"));
      return await validatePortable(directory);
    } catch { /* A moved or invalid installation can be configured again. */ }
  }
  const legacy = await legacyPortableLauncher();
  if (legacy || !required) return legacy;
  throw new Error("Could not find the portable ComfyUI run_nvidia_gpu.bat above Arcshift.");
}

async function portableCommand(installation) {
  if (installation.command) return { command: installation.command, args: [...installation.args] };
  return comfyCommand(await readFile(installation.launcher, "utf8"), installation.directory);
}

export async function configuredComfyInstallation() {
  try {
    const installation = await portableLauncher({ required: false });
    if (!installation) return null;
    await portableCommand(installation);
    return installation.directory;
  } catch { return null; }
}

export async function findComfyInstallations() {
  if (process.platform !== "win32") return [];
  const home = homedir();
  const commonFolders = [home, ...["Desktop", "Documents", "Downloads"].map((name) => join(home, name))];
  const names = ["ComfyUI_windows_portable", "ComfyUI_windows_portable_amd", "ComfyUI_windows_portable_intel", "ComfyUI"];
  const candidates = [
    await configuredComfyInstallation(),
    ...directoriesToRoot(appDirectory),
    ...commonFolders.flatMap((folder) => names.map((name) => join(folder, name))),
  ];
  const installations = await Promise.all(candidates.filter(Boolean).map((directory) => validatePortable(directory).catch(() => null)));
  return [...new Map(installations.filter(Boolean).map(({ directory }) => [directory.toLowerCase(), directory])).values()];
}

export async function portableComfyPaths() {
  return pathsForInstallation(await portableLauncher());
}

async function pathsForInstallation(installation) {
  const { directory } = installation;
  const { command: python, args } = await portableCommand(installation);
  const option = (name) => {
    const index = args.findLastIndex((arg) => arg === name || arg.startsWith(`${name}=`));
    if (index >= 0) return args[index] === name ? args[index + 1] : args[index].slice(name.length + 1);
  };
  const mainScript = args.find((arg) => /(?:^|[\\/])ComfyUI[\\/]main\.py$/i.test(arg));
  const base = option("--base-directory") || dirname(resolve(directory, mainScript));
  return {
    python, directory,
    customNodesDirectory: resolve(directory, base, "custom_nodes"),
    input: resolve(directory, option("--input-directory") || join(base, "input")),
    output: resolve(directory, option("--output-directory") || join(base, "output")),
    models: resolve(directory, option("--models-directory") || join(base, "models")),
  };
}

async function launch(command, args, options) {
  const child = spawn(command, args, { detached: true, windowsHide: true, stdio: "ignore", ...options });
  await new Promise((resolveSpawn, reject) => { child.once("spawn", resolveSpawn); child.once("error", reject); });
  child.unref(); return child;
}

const openBrowser = (url) => launch("cmd.exe", ["/d", "/c", "start", "", url], { cwd: appDirectory });

async function launchPortable(installation, endpoint, restarting = false) {
  await checkUserRefmodDirectory(STUDIO_REFMODS_DIRECTORY);
  const { command, args } = await portableCommand(installation);
  const script = args.findIndex((arg) => samePath(resolve(installation.directory, arg), join(installation.directory, "ComfyUI", "main.py")));
  if (script >= 0) args[script] = resolve(installation.directory, args[script]);
  if (installation.configured || restarting) {
    args.push("--port", endpoint.port || "80");
    if (installation.configured || endpoint.hostname === "[::1]") {
      args.push("--listen", endpoint.hostname === "[::1]" ? "::1" : "127.0.0.1");
    }
  }
  return launch(command, args, { cwd: installation.directory });
}

async function saveComfyInstallation(directory) {
  const settings = dirname(installationFile);
  const temporary = `${installationFile}.${randomUUID()}.tmp`;
  try {
    await mkdir(settings, { recursive: true });
    if (!(await fileInfo(settings))?.isDirectory()) throw new Error("Not an ordinary folder");
    await writeFile(temporary, `${JSON.stringify({ directory }, null, 2)}\n`, { flag: "wx" });
    await rename(temporary, installationFile);
  } catch {
    throw new InputError("Could not save the ComfyUI installation in User/comfy-installation.json.", 500);
  } finally { await unlink(temporary).catch(() => {}); }
}

export async function configureComfyInstallation(directory, comfyUrl, onLaunchError = () => {}) {
  const installation = await validatePortable(directory);
  const endpoint = localUrl(comfyUrl);
  const url = new URL("/system_stats", endpoint);
  const release = await startupLock();
  if (!release) {
    const current = await configuredComfyInstallation();
    if (current && samePath(installation.directory, current)) return current;
    throw new InputError("ComfyUI is starting. Wait a moment and try again.", 409);
  }
  let starting = false;
  try {
    const connected = await ready(url, "ComfyUI", comfyStats);
    await saveComfyInstallation(installation.directory);
    if (!connected) {
      const child = await launchPortable(installation, endpoint);
      starting = true;
      void waitReady(url, "ComfyUI", comfyStats, child)
        .catch((error) => { console.warn(error.message); onLaunchError(error.message); })
        .finally(release).catch((error) => console.warn(error.message));
    }
    return installation.directory;
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(error.message, 502);
  } finally { if (!starting) await release(); }
}

export async function prepareRestart(comfyUrl, port) {
  if (process.platform !== "win32") throw new InputError("Restarting Arcshift requires Windows.");
  await portableCommand(await portableLauncher());
  const child = await launch(process.execPath, [fileURLToPath(import.meta.url), "--wait-for-studio-exit", String(process.pid), "--gui"], {
    cwd: appDirectory, env: { ...process.env, COMFYUI_URL: comfyUrl, PORT: String(port) },
  });
  return () => child.kill();
}

async function startupLock() {
  const key = createHash("sha256").update(appDirectory.toLowerCase()).digest("hex");
  // Use the same startup lock as older launchers during an in-place update.
  const pipe = String.raw`\\.\pipe\workflow-studio-start-${key}`;
  // Windows releases the named pipe even if the launcher exits unexpectedly.
  const lock = createServer((socket) => socket.destroy());
  try { await once(lock.listen(pipe), "listening"); }
  catch (error) {
    if (error.code === "EADDRINUSE") return null;
    throw error;
  }
  return () => once(lock.close(), "close");
}
async function previewModelRoot(root) {
  const folders = [root];
  for (const folder of folders) {
    for await (const entry of await opendir(folder)) {
      // ComfyUI follows links while building its catalog. The setup scanner can inspect this library without following them.
      if (entry.isSymbolicLink()) return null;
      if (entry.isDirectory()) folders.push(join(folder, entry.name));
    }
  }
  return root;
}

async function launchOnboardingPreview() {
  const [{ startOnboardingPreview }, { storageDirectory }] = await Promise.all([
    import("./server.mjs"),
    import("./onboarding-storage.mjs"),
  ]);
  const portReservation = createServer();
  await once(portReservation.listen(0, "127.0.0.1"), "listening");
  const { port } = portReservation.address();
  await once(portReservation.close(), "close");
  const comfyUrl = `http://127.0.0.1:${port}`;
  const statsUrl = new URL("/system_stats", comfyUrl);
  const temp = localDrivePath(tmpdir()) && await storageDirectory(tmpdir());
  if (!temp) throw new Error("Onboarding needs a local temporary folder.");
  const scratch = await mkdtemp(join(temp, "arcshift-comfy-onboarding-"));
  const logPath = join(scratch, "comfyui.log");
  let installation, selectedPaths, child, configuring, launchError = "";

  async function configure(folder) {
    const selected = await validatePortable(folder);
    if (child && child.exitCode === null && child.signalCode === null) {
      if (samePath(installation, selected.directory)) return installation;
      throw new InputError("Reopen the onboarding preview to choose another installation.", 409);
    }
    selectedPaths = await pathsForInstallation(selected);
    const root = await storageDirectory(selectedPaths.models).catch(() => null);
    const models = root && await previewModelRoot(root).catch(() => null);
    const args = ["-B", "-s", join(selected.directory, "ComfyUI", "main.py"),
      "--base-directory", scratch, "--listen", "127.0.0.1", "--port", String(port),
      "--disable-auto-launch", "--disable-all-custom-nodes", "--disable-assets", "--disable-api-nodes"];
    if (models) args.push("--models-directory", models);
    if (selected.args.includes("--cpu")) args.push("--cpu");
    if (selected.args.includes("--directml")) args.push("--directml");
    launchError = "";
    const log = await open(logPath, "w");
    try { child = await launch(selected.command, args, { cwd: scratch, stdio: ["ignore", log.fd, log.fd] }); }
    finally { await log.close(); }
    installation = selected.directory;
    void waitReady(statsUrl, "ComfyUI", comfyStats, child).catch((error) => {
      launchError = error.message.replace("Check its normal startup log.", "Check the startup log in the preview terminal.");
      console.warn(launchError, logPath);
    });
    return installation;
  }

  const closeComfy = async () => {
    await configuring?.catch(() => {});
    if (child && child.exitCode === null && child.signalCode === null) {
      child.ref();
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    if (samePath(await realpath(scratch), scratch) && samePath(dirname(scratch), temp)) {
      await rm(scratch, { recursive: true, force: true });
    }
  };
  const setup = {
    installation: () => installation,
    findInstallations: findComfyInstallations,
    launchError: () => launchError,
    async configure(folder) {
      if (configuring) throw new InputError("ComfyUI is starting. Wait a moment and try again.", 409);
      configuring = configure(folder);
      try { return await configuring; }
      finally { configuring = undefined; }
    },
  };
  let preview;
  try { preview = await startOnboardingPreview({ setup, comfyUrl, resolveStoragePaths: async () => selectedPaths, downloadModels: true }); }
  catch (error) { await closeComfy(); throw error; }
  preview.once("close", () => { void closeComfy().catch((error) => console.warn(error.message)); });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { preview.close(); preview.closeAllConnections(); });
  return preview;
}

async function main() {
  if (process.platform !== "win32") throw new Error("This launcher requires Windows.");
  if (process.argv.includes("--preview-onboarding")) {
    const preview = await launchOnboardingPreview();
    const url = `http://127.0.0.1:${preview.address().port}`;
    console.log(`${APP_NAME} onboarding preview at ${url}`);
    console.log("Press Ctrl+C to stop the preview.");
    if (process.argv.includes("--open")) await openBrowser(url);
    return;
  }
  const port = Number(process.env.PORT || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be between 1 and 65535.");
  const studioUrl = `http://127.0.0.1:${port}`;
  const comfyUrl = process.env.COMFYUI_URL || "http://127.0.0.1:8188";
  const restartFlag = process.argv.indexOf("--wait-for-studio-exit");
  if (restartFlag !== -1) {
    const pid = Number(process.argv[restartFlag + 1]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff || pid === process.pid) throw new Error("Invalid Arcshift process ID.");
    await waitForProcessExit(pid, 35_000, "Arcshift did not close in time. Use Start Arcshift.bat to try again.");
  }
  const release = await startupLock();
  if (!release) { console.log("Startup is already in progress. Please wait for Arcshift to open."); return; }
  const services = { comfyUrl, studioUrl };
  const restarting = restartFlag !== -1;
  const comfyStartup = (async () => {
    const installation = await portableLauncher({ required: restarting });
    if (installation) await startServices({
      ...services, startComfy: () => launchPortable(installation, localUrl(comfyUrl), restarting),
    });
  })().catch((error) => console.warn(error.message));
  try {
    await startServices({
      ...services, studioVersion: SERVER_VERSION, restartStudio: () => stopStudio(studioUrl),
      startStudio: () => launch(process.execPath, [join(appDirectory, "server.mjs")], { cwd: appDirectory }),
    });
    console.log(`${APP_NAME} ${APP_VERSION} is ready at ${studioUrl}`);
    if (process.argv.includes("--open")) await openBrowser(studioUrl);
  } finally {
    // Keep the lock while ComfyUI binds its port so a second launcher cannot start it again.
    await comfyStartup;
    await release();
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(async (error) => {
    console.error(error.message);
    if (process.argv.includes("--gui")) await launch("wscript.exe", ["//nologo", join(appDirectory, "Start Arcshift.vbs"), "--error", error.message]).catch(() => {});
    process.exitCode = 1;
  });
}
