import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const manifest = readFileSync(join(root, "package.json"), "utf8");
export const { name: APP_ID, version: APP_VERSION, repository: APP_REPOSITORY } = JSON.parse(manifest);
export const APP_NAME = "Arcshift";
const hash = createHash("sha256").update("package.json").update(manifest);
for (const [directory, extension] of [["", ".mjs"], ["", ".py"], ["workflows", ".json"]]) {
  let entries;
  try { entries = readdirSync(join(root, directory), { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT" && directory) continue; throw error; }
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(extension)).sort((a, b) => a.name.localeCompare(b.name))) {
    hash.update(join(directory, entry.name)).update(readFileSync(join(root, directory, entry.name)));
  }
}
export const SERVER_VERSION = hash.digest("hex");
