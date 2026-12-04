import { execFile } from "node:child_process";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { portableComfyPaths } from "./start.mjs";
import { InputError } from "./workflow.mjs";

const script = fileURLToPath(new URL("./character-swap-mosaic.py", import.meta.url));
const maxPhotoBytes = 5 * 1024 * 1024;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const invalidPhotos = () => new InputError("Could not read the character's identity photos. Replace any damaged photos and try again.", 422);
const unavailable = () => new InputError("Could not build the character's identity mosaic.", 500);

async function pythonPaths() {
  if (process.platform !== "win32") return { python: "python3", directory: dirname(script) };
  const portable = fileURLToPath(new URL("../../", import.meta.url));
  const config = await portableComfyPaths().catch(() => ({
    python: join(portable, "python_embeded", "python.exe"), directory: portable,
  }));
  if ([config.python, config.directory].some((path) => !isAbsolute(path) || /^(?:\\[?.]\\)?z:/i.test(path))) throw unavailable();
  return config;
}

export async function buildCharacterSwapMosaic(photos) {
  if (!Array.isArray(photos) || photos.length < 2 || photos.length > 6
    || [...photos].some((photo) => !Buffer.isBuffer(photo) || !photo.length || photo.length > maxPhotoBytes)) throw invalidPhotos();
  const { python, directory } = await pythonPaths();
  const header = Buffer.alloc((photos.length + 1) * 4);
  header.writeUInt32BE(photos.length);
  photos.forEach((photo, index) => header.writeUInt32BE(photo.length, (index + 1) * 4));

  return new Promise((resolve, reject) => {
    const child = execFile(python, ["-I", "-B", script], {
      cwd: directory, windowsHide: true, timeout: 15_000, maxBuffer: 24 * 1024 * 1024, encoding: "buffer",
    }, (error, output) => {
      if (error?.code === 2) reject(invalidPhotos());
      else if (error || output.length < 33 || !output.subarray(0, 8).equals(pngSignature)) reject(unavailable());
      else resolve(output);
    });
    const input = child.stdin;
    if (!input) return;
    input.on("error", () => {});
    input.write(header);
    for (const photo of photos) input.write(photo);
    input.end();
  });
}
