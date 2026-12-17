import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createLoraLibrary } from "../lora-library.mjs";
import { createImageLibraryFixture } from "./mock-comfy.mjs";

test("LoRA details are shared across path separators and reject unsafe links and invalid covers", async (t) => {
  const { directory, cleanup } = await createImageLibraryFixture();
  t.after(cleanup);
  const library = createLoraLibrary(directory);
  const name = "H3/Film.safetensors", url = "https://civitai.com/models/345";
  await Promise.all([
    library.update({ action: "favorite", name, favorite: true }),
    library.update({ action: "save", name: "h3\\Film.safetensors", url }),
  ]);
  for (const invalid of ["javascript:alert(1)", "file:///test", "https://user:pass@example.org", "not a URL"]) {
    await assert.rejects(library.update({ action: "save", name, url: invalid }), /https/);
  }
  await assert.rejects(library.update({ action: "save", name, url, cover: "data:image/svg+xml;base64,YQ==" }), /JPEG/);
  assert.deepEqual(await createLoraLibrary(directory).read(), { [name.toLowerCase()]: { favorite: true, url, cover: null } });
  await library.update({ action: "favorite", name, favorite: false });
  await library.update({ action: "save", name, url: "" });
  assert.deepEqual(await library.read(), {});
});

test("LoRA deletion requires confirmation, a catalog entry and an ordinary file under models/loras", async (t) => {
  const { directory, cleanup } = await createImageLibraryFixture();
  t.after(cleanup);
  const models = join(directory, "models"), root = join(models, "loras");
  await mkdir(root, { recursive: true });
  const name = "Film.safetensors", path = join(root, name);
  await writeFile(path, "fixture");
  await symlink(join(directory, "pasted"), join(root, "linked"), "junction");
  const catalog = [name, "../Film.safetensors", "linked/Film.safetensors", "other.json"];
  const library = createLoraLibrary(directory, async () => models, async () => catalog);
  const remove = (name, confirm = name) => library.update({ action: "delete", name, confirm });
  await library.update({ action: "favorite", name, favorite: true });
  await assert.rejects(remove(name, "different"), /Confirm/);
  await assert.rejects(remove("unknown.pt"), /catalog/);
  await assert.rejects(remove("../Film.safetensors"), /relative/);
  await assert.rejects(remove("linked/Film.safetensors"), /configured storage/);
  await assert.rejects(remove("other.json"), /LoRA file/);
  assert.equal(await readFile(path, "utf8"), "fixture");
  await remove(name);
  await assert.rejects(readFile(path), { code: "ENOENT" });
  assert.deepEqual(await library.read(), {});
});
