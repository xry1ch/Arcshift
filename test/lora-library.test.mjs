import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createLoraLibrary } from "../lora-library.mjs";
import { civitaiDetails } from "../civitai.mjs";
import { createImageLibraryFixture } from "./mock-comfy.mjs";

test("manual trigger words can be the only LoRA detail and can be removed", async t => {
  const { directory, cleanup } = await createImageLibraryFixture();
  t.after(cleanup);
  const library = createLoraLibrary(directory);
  const request = { name: "paper.safetensors", action: "save", url: "" };
  await library.update({ ...request, triggerWords: " paper, folded paper " });
  assert.equal((await library.read())[request.name].triggerWords, "paper, folded paper");
  await library.update({ ...request, triggerWords: "" });
  assert.deepEqual(await library.read(), {});
});

test("Civitai matches versions by file, skips videos and checks each cover redirect", async () => {
  const url = "https://civitai.com/models/100/test";
  const version = { id: 20, modelId: 100, files: [{ name: "model.safetensors" }], trainedWords: ["folded paper", "paper"],
    images: [{ type: "video", url: "https://image.civitai.com/movie" }, { url: "https://image.civitai.com/bad" }, { url: "https://image.civitai.com/ok" }] };
  const calls = [];
  const request = async address => {
    calls.push(address);
    if (address.endsWith("/models/100")) return Response.json({ modelVersions: [{ id: 10 }, version] });
    if (address.endsWith("/model-versions/20")) return Response.json(version);
    if (address.endsWith("/bad")) return Response.redirect("https://example.com/image.jpg");
    return new Response("jpeg", { headers: { "content-type": "image/jpeg" } });
  };
  const details = await civitaiDetails({ url, name: "folder/Model.safetensors" }, request);
  assert.equal(details.triggerWords, "folded paper, paper");
  assert.equal(details.index, 1);
  assert.equal(details.cover.type, "image/jpeg");
  assert.deepEqual(calls, ["https://civitai.com/api/v1/models/100", "https://image.civitai.com/bad", "https://image.civitai.com/ok"]);
  assert.deepEqual(await civitaiDetails({ url: url + "?modelVersionId=20" }, request), details);
  await assert.rejects(civitaiDetails({ url: url.replace("100", "101") + "?modelVersionId=20" }, request), /unavailable/);
  await assert.rejects(civitaiDetails({ url: "https://other.example/models/1" }, request), /Civitai/);
});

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
