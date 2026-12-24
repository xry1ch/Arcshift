import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../server.mjs";
import { VIDEO_DEFAULTS } from "../video.mjs";
import { FINISH_PRESETS } from "../workflow.mjs";

test("preset updates merge safely and survive a Studio restart", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "workflow-studio-presets-"));
  const presetsFile = join(directory, "presets.json");
  t.after(async () => { await rm(presetsFile, { force: true }); await rmdir(directory); });
  async function start() {
    const app = createApp({ presetsFile });
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    return app;
  }
  async function close(app) {
    const closed = once(app, "close");
    app.close(); app.closeAllConnections();
    await closed;
  }
  let app = await start();
  t.after(() => close(app));
  const request = (data) => fetch(`http://127.0.0.1:${app.address().port}/api/presets`, data && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  const call = async (data) => {
    const response = await request(data);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const lora = (name, strength) => ({ name, loras: [{ name: "KREA/example.safetensors", enabled: true, strength, strengthClip: null }] });
  const saved = lora("Saved", 1), fresh = lora("Fresh", 0.7), legacy = lora("Legacy", 0.5), edit = lora("Edit", 0.3);
  const qwen = lora("Qwen", 0.5), remix = lora("Portrait", 0.8), swap = lora("Portrait", 0.4);
  const enhance = { name: "Enhance example", id: "custom:enhance example", text: "Describe lighting." };
  const image = { name: "Editorial", id: "custom:editorial", text: "Describe the light and framing." };
  const renamed = { name: "Editorial portrait", id: "custom:editorial portrait", text: "Describe the subject and framing." };
  const finish = { name: "My portrait", finish: { ...FINISH_PRESETS[0].finish, warmth: 7 } };

  assert.deepEqual(await call(), { generation: [], edit: [], qwen: [], i2i: [], pruna: [], video: [], "video-settings": [], character: [], "character-remix": [], "character-swap": [], enhance: [], "image-enhance": [], finish: [] });
  const video = { name: "Ultra Fast", settings: { ...VIDEO_DEFAULTS, seed: 42, prompt: "Draft" } };
  const library = await call({ action: "save", scope: "video-settings", preset: video });
  const [stored] = library["video-settings"];
  assert.equal(stored.settings.steps, VIDEO_DEFAULTS.steps);
  for (const key of ["seed", "randomSeed", "lm", "prompt", "loras", "mode"]) assert.ok(!(key in stored.settings));
  video.settings.steps = 0;
  assert.equal((await request({ action: "save", scope: "video-settings", preset: video })).status, 400);
  await call({ action: "save", scope: "generation", preset: saved });
  const importLegacy = { action: "import", presets: { generation: [lora("saved", 99), legacy] } };
  await Promise.all([
    call(importLegacy),
    call({ action: "save", scope: "generation", preset: fresh }),
    call({ action: "save", scope: "edit", preset: edit }),
    call({ action: "save", scope: "qwen", preset: qwen }),
    call({ action: "save", scope: "character-remix", preset: remix }),
    call({ action: "save", scope: "character-swap", preset: swap }),
    call({ action: "save", scope: "enhance", preset: enhance }),
    call({ action: "save", scope: "image-enhance", preset: image }),
    call({ action: "save", scope: "finish", preset: finish }),
  ]);
  await call({ action: "edit", scope: "image-enhance", name: image.name, preset: renamed });
  const updated = await call(importLegacy);
  assert.deepEqual(updated.generation.toSorted((a, b) => a.name.localeCompare(b.name)), [fresh, legacy, saved]);
  assert.deepEqual(updated.edit, [edit]);
  assert.deepEqual(updated.qwen, [qwen]);
  assert.deepEqual(updated.character, []);
  assert.deepEqual(updated["character-remix"], [remix]);
  assert.deepEqual(updated["character-swap"], [swap]);
  assert.deepEqual(updated.enhance, [enhance]);
  assert.deepEqual(updated["image-enhance"], [renamed]);
  assert.deepEqual(updated.finish, [finish]);
  await call({ action: "delete", scope: "generation", name: "Legacy" });
  const expected = { ...updated, generation: updated.generation.filter((preset) => preset.name !== "Legacy") };

  await close(app);
  app = await start();
  assert.deepEqual(await call(), expected);
  const invalid = await request({ action: "save", scope: "generation", preset: lora("Invalid", 101) });
  assert.equal(invalid.status, 400);
  const excessive = { name: "Invalid", loras: Array(64).fill(remix.loras[0]) };
  for (const scope of ["character-remix", "character-swap"]) {
    assert.equal((await request({ action: "save", scope, preset: excessive })).status, 400);
  }
  assert.equal((await request({ action: "save", scope: "image-enhance", preset: { ...image, name: "CUSTOM", id: "custom:custom" } })).status, 400);
  await call({ action: "save", scope: "image-enhance", preset: image });
  const collision = await request({ action: "edit", scope: "image-enhance", name: renamed.name, preset: image });
  assert.equal(collision.status, 409);
  assert.deepEqual((await call())["image-enhance"], [renamed, image]);
  assert.deepEqual(await call({ action: "delete", scope: "image-enhance", name: image.name }), expected);
  for (const preset of [{ ...finish, name: "soft daylight" }, { ...finish, finish: { ...finish.finish, warmth: 101 } }]) {
    assert.equal((await request({ action: "save", scope: "finish", preset })).status, 400);
  }
  assert.deepEqual(await call(), expected);

  await writeFile(presetsFile, "{incomplete");
  const failed = await request({ action: "save", scope: "generation", preset: legacy });
  assert.ok(failed.status >= 400);
  assert.equal(await readFile(presetsFile, "utf8"), "{incomplete");
});
