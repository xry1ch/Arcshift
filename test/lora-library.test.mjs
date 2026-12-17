import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createLoraLibrary } from "../lora-library.mjs";
import { civitaiByHash, civitaiDetails } from "../civitai.mjs";
import { createApp } from "../server.mjs";
import { createImageLibraryFixture } from "./mock-comfy.mjs";

test("LoRA detection starts only after restart, preserves edits and caches hits and misses", async t => {
  const { directory, cleanup } = await createImageLibraryFixture();
  const models = join(directory, "models"), root = join(models, "loras");
  const setupProgressFile = join(directory, "onboarding.json");
  await writeFile(setupProgressFile, JSON.stringify({ stage: "complete" }));
  await mkdir(join(root, "H3"), { recursive: true });
  const name = "H3/Film.safetensors", key = name.toLowerCase();
  await writeFile(join(root, name), "fixture");
  await writeFile(join(root, "Unknown.pt"), "unknown");
  await writeFile(join(root, "metadata.json"), "ignored");
  const library = createLoraLibrary(directory);
  await library.update({ action: "favorite", name, favorite: true });
  const sha = value => createHash("sha256").update(value).digest("hex");
  const calls = [];
  async function civitaiFetch(url) {
    const hash = url.split("/").pop();
    calls.push(url);
    if (hash !== sha("fixture")) return new Response(null, { status: 404 });
    await library.update({ action: "save", name, url: "", triggerWords: "my edit" });
    return Response.json({ id: 20, modelId: 100, files: [{ hashes: { SHA256: hash.toUpperCase() } }], trainedWords: ["paper"] });
  }
  let server, origin;
  const get = async path => (await fetch(origin + path)).json();
  const toggle = autoFillLoras => fetch(origin + "/api/settings", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ autoFillLoras }) });
  async function start() {
    if (server) await new Promise(resolve => server.close(resolve));
    server = createApp({ setupProgressFile, resolveStoragePaths: async () => ({ models }), civitaiFetch });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    origin = "http://127.0.0.1:" + server.address().port;
  }
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await cleanup();
  });
  async function restartAndScan() {
    await start();
    for (let i = 0; i < 100; i++) {
      const scan = await get("/api/loras/scan");
      if (scan && !scan.running) return scan;
      await delay(25);
    }
    assert.fail("Startup scan did not finish");
  }
  await start();
  assert.equal(await get("/api/loras/scan"), null);
  assert.equal((await toggle(true)).status, 200);
  assert.equal(await get("/api/loras/scan"), null);
  assert.deepEqual(calls, []);
  assert.deepEqual(await restartAndScan(), { running: false, total: 2, checked: 2, updated: 1, errors: 0 });
  assert.deepEqual(calls.sort(), ["fixture", "unknown"].map(value => "https://civitai.com/api/v1/model-versions/by-hash/" + sha(value)).sort());
  assert.deepEqual(await get("/api/loras"), { [key]: {
    favorite: true, url: "https://civitai.com/models/100?modelVersionId=20", triggerWords: "my edit", cover: null,
  } });
  await library.update({ action: "save", name, url: "", triggerWords: "" });
  assert.equal((await restartAndScan()).updated, 0);
  assert.equal(calls.length, 2);
  await writeFile(join(root, "Unknown.pt"), "changed");
  await restartAndScan();
  assert.equal(calls.length, 3);
  assert.ok(calls.at(-1).endsWith(sha("changed")));
  assert.equal((await toggle(false)).status, 200);
  await start();
  assert.equal(await get("/api/loras/scan"), null);
});

test("turning off LoRA detection cancels an active request and skips the next file", { timeout: 5000 }, async t => {
  const { directory, cleanup } = await createImageLibraryFixture();
  const models = join(directory, "models"), root = join(models, "loras");
  const setupProgressFile = join(directory, "onboarding.json");
  await writeFile(setupProgressFile, JSON.stringify({ stage: "complete", autoFillLoras: true }));
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "first.sft"), "first");
  await writeFile(join(root, "second.pt"), "second");
  const started = Promise.withResolvers();
  let requests = 0;
  const server = createApp({ setupProgressFile, resolveStoragePaths: async () => ({ models }),
    async civitaiFetch(url, { signal }) {
      requests++;
      started.resolve(signal);
      await once(signal, "abort");
      signal.throwIfAborted();
    },
  });
  server.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await cleanup();
  });
  const signal = await started.promise;
  const origin = "http://127.0.0.1:" + server.address().port;
  const response = await fetch(origin + "/api/settings", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ autoFillLoras: false }) });
  assert.equal(response.status, 200);
  assert.equal(signal.aborted, true);
  assert.equal(requests, 1);
  assert.deepEqual(await createLoraLibrary(directory).read(), {});
});

test("LoRA hashes must match the returned file and a custom cover prevents image downloads", async () => {
  const hash = "a".repeat(64), signal = new AbortController().signal;
  const version = { id: 20, modelId: 100, files: [{ hashes: { SHA256: hash } }], trainedWords: ["paper"],
    images: [{ url: "https://image.civitai.com/cover.jpg" }] };
  const request = async address => {
    assert.ok(address.startsWith("https://civitai.com/api/v1/model-versions/by-hash/"));
    return Response.json(version);
  };
  assert.equal(await civitaiByHash("b".repeat(64), true, request, signal), null);
  assert.equal((await civitaiByHash(hash, false, request, signal)).triggerWords, "paper");
  await assert.rejects(civitaiByHash(hash, true, async () => new Response(null, { status: 429 }), signal), /unavailable/);
});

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
