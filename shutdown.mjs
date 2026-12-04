import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { InputError } from "./workflow.mjs";

const execute = promisify(execFile);

export async function waitForProcessExit(pid, timeout, message) {
  const deadline = Date.now() + timeout;
  for (;;) {
    try { process.kill(pid, 0); }
    catch (error) { if (error.code === "ESRCH") return; throw error; }
    if (Date.now() >= deadline) throw new InputError(message, 502);
    await delay(100);
  }
}

export async function stopComfy(comfyUrl) {
  if (process.platform !== "win32") throw new InputError("Automatic shutdown requires Windows. Stop ComfyUI from its console.");
  const port = Number(new URL(comfyUrl).port || 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new InputError("Invalid ComfyUI port.");
  const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const options = { windowsHide: true, timeout: 10_000 };
    const { stdout } = await execute("netstat.exe", ["-ano", "-p", "tcp"], options);
    const pattern = new RegExp(String.raw`^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::\]|\[::1\]):${port}\s+\S+\s+LISTENING\s+(\d+)\s*$`);
    const listeners = [...new Set(stdout.split(/\r?\n/).map((line) => line.match(pattern)?.[1]).filter(Boolean))];
    if (!listeners.length) return { comfy: "already-stopped" };
    if (listeners.length !== 1) throw new InputError(`Multiple services listen on port ${port}. Stop ComfyUI from its console.`, 502);
    const pid = Number(listeners[0]);
    const command = `Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' | Select-Object Name,CommandLine | ConvertTo-Json -Compress`;
    const metadata = await execute(powershell, ["-NoProfile", "-NonInteractive", "-Command", command], options);
    const info = JSON.parse(metadata.stdout.trim());
    const normalized = String(info?.CommandLine || "").replaceAll(String.fromCharCode(92), "/");
    if (!["python.exe", "pythonw.exe", "python3.exe"].includes(info?.Name?.toLowerCase()) || !/(?:^|[\s"/])ComfyUI\/main\.py(?:["\s]|$)/i.test(normalized)) {
      throw new InputError(`The service on port ${port} could not be verified as ComfyUI. It has not been stopped.`, 502);
    }
    process.kill(pid);
    await waitForProcessExit(pid, 5000, "ComfyUI did not stop in time. Stop it from its console and try again.");
    return { comfy: "stopped" };
  } catch (failure) {
    if (failure instanceof InputError) throw failure;
    if (failure.code === "ESRCH") return { comfy: "already-stopped" };
    throw new InputError("Could not stop ComfyUI. Stop it from its console and try again.", 502);
  }
}
