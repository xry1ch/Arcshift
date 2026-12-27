import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { InputError } from "./workflow.mjs";

export async function updateBlocker() {
  try {
    await lstat(new URL("./.git", import.meta.url));
    return "This is a Git checkout. Update it with Git to preserve local changes.";
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return "";
  }
}

export async function installRelease(release, python, fetchRelease) {
  const chunks = [];
  try {
    const response = await fetchRelease(release.archive, {
      redirect: "error", signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 64 * 1024 * 1024) throw new Error();
      chunks.push(chunk);
    }
  } catch {
    throw new InputError("Could not download the release from GitHub. Check your connection and try again.", 502);
  }
  const script = fileURLToPath(new URL("./install-update.py", import.meta.url));
  await new Promise((resolve, reject) => {
    const child = execFile(python, ["-I", script, release.version], { windowsHide: true }, (error) => {
      if (!error) return resolve();
      console.warn("Arcshift update failed:", error.message.trim().split("\n").at(-1));
      reject(new InputError("Could not verify or install the update. Check disk space and folder permissions, then try again.", 500));
    });
    if (!child.stdin) return;
    child.stdin.on("error", () => { /* An early exit is reported by execFile. */ });
    child.stdin.end(Buffer.concat(chunks));
  });
}
