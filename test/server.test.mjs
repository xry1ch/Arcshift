import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createApp, startOnboardingPreview } from "../server.mjs";
import { APP_VERSION } from "../server-version.mjs";
import { DEFAULTS } from "../workflow.mjs";
import { createMockComfy, CATALOG } from "./mock-comfy.mjs";
import { EDIT_DEFAULTS } from "../klein.mjs";
import { QWEN_EDIT_DEFAULTS } from "../qwen-image-edit.mjs";
import { VIDEO_DEFAULTS } from "../video.mjs";
import { POST_DEFAULTS } from "../post.mjs";
import { GENERATION_PACKS, VIDEO_PACKS } from "../onboarding-model-sources.mjs";
import { makePng } from "./png.mjs";

const officialKreaModels = ["krea2Turbo_fp8_scaled_v10.safetensors", "krea2_turbo_fp8_scaled.safetensors"];
const officialKlein = "flux-2-klein-9b-fp8.safetensors";
const alternateKlein = "KLEIN 9b/studio-edit.safetensors";
const h3ImageFileIds = ["h3-image-model", "h3-image-text-encoder", "h3-image-vae"];
const characterSwapLoraId = "h3-image-character-swap-lora";
const h3VideoFiles = VIDEO_PACKS[0].files;
const h3VideoBase = h3VideoFiles[0].filename;
const settingsDefaults = {
  rememberPrompts: true, rememberMedia: true, desktopNotifications: false, reduceAnimations: false,
  recentSavesLimit: 8, freeVram: "off", visibleWorkspaces: ["generation", "edit", "i2i", "character", "video", "video-edit", "post"],
};
const mock = createMockComfy({ pruna: { models: [...officialKreaModels, alternateKlein, h3VideoBase] } });
let app;
let origin;
const call = async (path, data, headers = {}) => {
  const response = await fetch(origin + path, { method: data ? "POST" : "GET", headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...headers }, body: data ? JSON.stringify(data) : undefined });
  return { status: response.status, data: await response.json() };
};
const generate = (settings = {}) => call("/api/generate", { ...structuredClone(DEFAULTS), prompt: "A quiet sunlit room", ...settings });

before(async () => {
  mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
  app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}` });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  origin = `http://127.0.0.1:${app.address().port}`;
});
after(async () => {
  const closed = once(app, "close"); app.close(); app.closeAllConnections(); await closed;
  for (const socket of mock.sockets) socket.destroy();
  const upstreamClosed = once(mock.server, "close"); mock.server.close(); mock.server.closeAllConnections(); await upstreamClosed;
});

test("arranca con catálogo, defaults y presets, sin instalar dependencias", async () => {
  const health = await call("/api/health");
  assert.match(health.data.version, /^[a-f0-9]{64}$/);
  assert.equal(health.data.app, "arcshift");
  assert.equal(health.data.appVersion, APP_VERSION);
  assert.equal((await call("/api/setup")).data.appVersion, health.data.appVersion);
  const postModule = await fetch(origin + "/post-media.js");
  assert.equal(postModule.status, 200);
  assert.match(postModule.headers.get("content-type"), /javascript/);
  const result = await call("/api/bootstrap");
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.presets, []);
  assert.deepEqual((await call("/api/bootstrap?panel=video")).data.presets, []);
  assert.deepEqual((await call("/api/bootstrap?panel=edit")).data.presets.map(({ name }) => name), ["Default", "Precise", "Reference"]);
  assert.deepEqual(result.data.defaults.loras, []);
  assert.deepEqual(result.data.catalog.samplers, ["euler", "heun"]);
  assert.deepEqual(result.data.catalog.models, [...CATALOG.models.filter((name) => /^KREA 2[\\/]/i.test(name)), ...officialKreaModels]);
  assert.deepEqual(result.data.catalog.loras, CATALOG.loras);
  assert.equal(result.data.catalog.loraChoices, undefined);
  assert.equal(result.data.connectionError, null);
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /worker-src 'self' blob:/);
  assert.doesNotMatch(page.headers.get("content-security-policy"), /unsafe-eval/);
  assert.match(await page.text(), /Approve and save/);
  const sound = await fetch(origin + "/completion-sound.js");
  assert.equal(sound.status, 200);
  assert.match(sound.headers.get("content-type"), /javascript/);
  const decoder = await fetch(origin + "/vendor/heic-to.js");
  assert.equal(decoder.status, 200);
  assert.match(decoder.headers.get("content-type"), /javascript/);
  assert.ok((await decoder.arrayBuffer()).byteLength > 1_000_000);
});

test("edit startup does not list input files before the first upload", async () => {
  mock.setNodeError("LoadImage", 500);
  try {
    const start = mock.calls.length;
    const result = (await call("/api/bootstrap?panel=edit")).data;
    assert.equal(result.connectionError, null);
    assert.ok(result.catalog.nodes.includes("LoadImage"));
    assert.deepEqual(result.catalog.models, [officialKlein, alternateKlein]);
    assert.equal(result.defaults.model, officialKlein);
    assert.deepEqual(result.modelChoices.model, [officialKlein, alternateKlein]);
    assert.equal(mock.calls.slice(start).some((item) => item.path === "/object_info/LoadImage"), false);
  } finally { mock.setNodeError("LoadImage", null); }
});

test("Krea workflows can select the official model outside the Krea subfolder", async () => {
  const results = await Promise.all(["i2i", "character"].map((panel) => call(`/api/bootstrap?panel=${panel}`)));
  for (const { data } of results) assert.ok(officialKreaModels.every((name) => data.catalog.models.includes(name)));
});

test("finishing onboarding keeps model choices, LoRA filters and per-tab storage", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "framefield-edit-setup-"));
  const progressFile = join(directory, "onboarding.json");
  let installation = null;
  const studio = createApp({
    comfyUrl: `http://127.0.0.1:${mock.server.address().port}`,
    setupProgressFile: progressFile,
    resolveStoragePaths: async () => ({ input: directory, output: directory }),
    setup: {
      installation: async () => installation,
      configure: async (folder) => installation = folder,
    },
  });
  studio.listen(0, "127.0.0.1");
  await once(studio, "listening");
  t.after(async () => {
    const closed = once(studio, "close");
    studio.close(); studio.closeAllConnections(); await closed;
    await rm(progressFile, { force: true });
    await rm(join(directory, "workspace.json"), { force: true });
    await rmdir(directory);
  });
  const url = `http://127.0.0.1:${studio.address().port}`;
  const post = (path, data) => fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const get = async (path) => (await fetch(url + path)).json();
  assert.equal((await post("/api/setup", { directory })).status, 200);
  assert.equal((await post("/api/setup/hardware", {})).status, 200);
  assert.equal((await post("/api/setup/finish", { stage: "edit", files: [] })).status, 409);
  const generation = { stage: "models", files: ["krea2-official"] };
  assert.equal((await (await post("/api/setup/finish", generation)).json()).stage, "edit");
  const edit = { stage: "edit", files: ["klein-model", "klein-text-encoder", "klein-vae"] };
  assert.equal((await (await post("/api/setup/finish", edit)).json()).stage, "video");
  const video = { stage: "video", files: h3VideoFiles.map(({ id }) => id) };
  assert.equal((await (await post("/api/setup/finish", video)).json()).stage, "loras");
  assert.equal((await get("/api/setup")).onboarding, "loras");
  assert.ok((await get("/api/setup/lora-folders")).folders.includes("KREA"));
  const finish = (folders) => post("/api/setup/finish", { stage: "loras", loraFolders: { global: false, folders } });
  assert.equal((await finish({ krea2: "../other" })).status, 400);
  assert.equal((await (await finish({ krea2: "KREA\\nested" })).json()).stage, "storage");
  assert.equal((await get("/api/setup")).onboarding, "storage");
  const paths = await get("/api/setup/storage");
  assert.equal(paths.input, directory);
  assert.equal(paths.output, directory);
  const finishStorage = (storage) => post("/api/setup/finish", { stage: "storage", storage });
  assert.equal((await finishStorage({ galleryFolder: "missing" })).status, 400);
  assert.equal((await finishStorage({ tabs: { post: { outputFolder: "../outside" } } })).status, 400);
  const finishTheme = (theme) => post("/api/setup/finish", { stage: "theme", theme });
  assert.equal((await finishTheme("light")).status, 409);
  assert.equal((await (await finishStorage({ tabs: { post: { outputFolder: "Projects\\Review", prefix: "Approved" } } })).json()).stage, "theme");
  assert.equal((await get("/api/setup")).onboarding, "theme");
  assert.equal((await finishTheme("system")).status, 400);
  const completed = await (await finishTheme("light")).json();
  assert.equal(completed.stage, "complete");
  assert.equal(completed.theme, "light");
  assert.equal((await get("/api/setup")).theme, "light");
  assert.deepEqual(completed.preferences.edit, { model: officialKlein, textEncoder: EDIT_DEFAULTS.textEncoder, vae: EDIT_DEFAULTS.vae, loras: [] });
  assert.deepEqual(completed.preferences.generation, { model: officialKreaModels[0], textEncoder: DEFAULTS.textEncoder, vae: DEFAULTS.vae });
  assert.deepEqual(completed.preferences.video, {
    model: h3VideoBase, textEncoder: VIDEO_DEFAULTS.textEncoder, vae: VIDEO_DEFAULTS.vae, audioVae: VIDEO_DEFAULTS.audioVae, loras: [],
  });
  const saved = JSON.parse(await readFile(progressFile, "utf8"));
  assert.equal(saved.theme, "light");
  assert.deepEqual(saved.loraFolders, { global: false, folders: { krea2: "KREA/nested" } });
  assert.deepEqual(saved.storage.tabs.post, { inputFolder: "", outputFolder: "Projects/Review", prefix: "Approved" });
  for (const panel of ["generation", "i2i", "character"]) {
    const { catalog, defaults } = await get(`/api/bootstrap?panel=${panel}`);
    assert.equal(defaults.model, officialKreaModels[0]);
    assert.deepEqual(defaults.loras, []);
    assert.deepEqual(catalog.loras, CATALOG.loras);
    assert.deepEqual(catalog.loraChoices, ["KREA/nested/other.safetensors"]);
  }
  const { catalog: editCatalog, defaults: editDefaults } = await get("/api/bootstrap?panel=edit");
  assert.equal(editDefaults.model, officialKlein);
  assert.deepEqual(editDefaults.loras, []);
  const videoDefaults = (await get("/api/bootstrap?panel=video")).defaults;
  assert.equal(videoDefaults.model, h3VideoBase);
  assert.deepEqual(videoDefaults.loras, []);
  assert.deepEqual(editCatalog.loraChoices ?? editCatalog.loras, CATALOG.loras);
  const uploaded = await fetch(url + "/api/post-upload?kind=image", { method: "POST", headers: { "Content-Type": "image/png" }, body: makePng(65, 81) });
  assert.equal(uploaded.status, 200);
  const { name: source } = await uploaded.json();
  const generated = await post("/api/generate", { panel: "post", source, post: { ...POST_DEFAULTS.post, operation: "colors" } });
  assert.equal(generated.status, 200);
  const { id } = await generated.json();
  const job = mock.jobs.get(id);
  assert.equal(job.graph["69"].inputs.filename_prefix, "Projects/Review/Approved");
  assert.equal(job.extra.framefield_panel, "post");
  job.status = "approval";
  const review = await get(`/api/jobs/${id}`);
  assert.equal(review.status, "approval");
  assert.equal(new URL(review.sourceImage, url).searchParams.get("filename"), source);
  assert.equal((await post("/api/decision", { id, requestId: review.approval.request_id, decision: "accept" })).status, 200);
  assert.equal((await get(`/api/jobs/${id}`)).sourceImage, review.sourceImage);
});

test("normal startup resumes the first missing step and keeps confirmed settings", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "framefield-resume-setup-"));
  const progressFile = join(directory, "onboarding.json");
  let installation = directory;
  const studio = createApp({
    comfyUrl: `http://127.0.0.1:${mock.server.address().port}`,
    setupProgressFile: progressFile,
    setup: {
      installation: async () => installation,
      configure: async (folder) => installation = folder,
    },
    resolveStoragePaths: async () => ({ input: directory, output: directory }),
  });
  await once(studio.listen(0, "127.0.0.1"), "listening");
  t.after(async () => {
    const closed = once(studio, "close");
    studio.close(); studio.closeAllConnections(); await closed;
    await rm(progressFile, { force: true });
    await rmdir(directory);
  });
  const url = `http://127.0.0.1:${studio.address().port}`;
  const setup = async () => (await fetch(url + "/api/setup")).json();
  const post = (path, body) => fetch(url + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await setup()).onboarding, "hardware");
  await assert.rejects(readFile(progressFile), { code: "ENOENT" });
  assert.equal((await post("/api/setup/hardware", {})).status, 200);
  assert.equal((await setup()).onboarding, "models");

  const settings = { loraFolders: { global: true, folders: {} }, storage: { tabs: {}, galleryFolder: "" }, theme: "retrowave" };
  const legacy = JSON.stringify({ stage: "complete", files: [], ...settings });
  await writeFile(progressFile, legacy);
  const completed = await setup();
  assert.equal(completed.onboarding, undefined);
  assert.equal(completed.theme, settings.theme);
  assert.equal(await readFile(progressFile, "utf8"), legacy);
  installation = null;
  assert.equal((await setup()).needsSetup, true);
  assert.equal((await post("/api/setup", { directory })).status, 200);
  assert.equal(await readFile(progressFile, "utf8"), legacy);

  const skipped = { files: [], preferences: {} };
  const incomplete = JSON.stringify({ stage: "complete", steps: { models: skipped, video: skipped }, ...settings });
  await writeFile(progressFile, incomplete);
  assert.equal((await setup()).onboarding, "edit");
  assert.equal(await readFile(progressFile, "utf8"), incomplete);
  const repair = await post("/api/setup/finish", { stage: "edit", files: [] });
  assert.equal(repair.status, 200);
  assert.equal((await repair.json()).stage, "complete");
  const repaired = JSON.parse(await readFile(progressFile, "utf8"));
  assert.deepEqual(repaired.steps, { models: skipped, edit: skipped, video: skipped });
  for (const [key, value] of Object.entries(settings)) assert.deepEqual(repaired[key], value);
  assert.equal((await setup()).onboarding, undefined);
});

test("general settings preserve onboarding and replace the cached Image Library", async (t) => {
  const temporary = await realpath(tmpdir());
  const directory = await mkdtemp(join(temporary, "framefield-general-settings-"));
  const progressFile = join(directory, "onboarding.json");
  const legacyEnhancePresetsFile = join(directory, "legacy-enhance-presets.json");
  const localPresets = {
    generation: [{ id: "original", name: "Default", text: "My saved local image instructions." }],
    video: [{ id: "default", mode: "i2va", name: "I2VA Default", text: "My saved local video instructions." }],
  };
  const input = join(directory, "input"), output = join(directory, "output");
  const firstGallery = "First gallery", secondGallery = "Second gallery";
  const original = {
    stage: "complete", files: ["krea2-official"], preferences: { generation: { model: officialKreaModels[0] } },
    theme: "retrowave", loraFolders: { global: true, folders: {} }, storage: { tabs: {}, galleryFolder: firstGallery },
  };
  const studio = createApp({
    comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, portable: true,
    setupProgressFile: progressFile, legacyEnhancePresetsFile, resolveStoragePaths: async () => ({ input, output }),
  });
  t.after(async () => {
    if (studio.listening) {
      const closed = once(studio, "close");
      studio.close(); studio.closeAllConnections(); await closed;
    }
    const target = await realpath(directory);
    assert.equal(dirname(target), temporary);
    await rm(target, { recursive: true, force: true });
  });
  await Promise.all([mkdir(join(input, firstGallery), { recursive: true }), mkdir(join(input, secondGallery), { recursive: true }), mkdir(output)]);
  await Promise.all([writeFile(progressFile, JSON.stringify(original)),
    writeFile(legacyEnhancePresetsFile, JSON.stringify(localPresets)),
    writeFile(join(input, firstGallery, "one.png"), makePng(2, 2)), writeFile(join(input, secondGallery, "two.png"), makePng(3, 3))]);
  await once(studio.listen(0, "127.0.0.1"), "listening");
  const url = `http://127.0.0.1:${studio.address().port}`;
  const get = async (path) => (await fetch(url + path)).json();
  const save = async (value) => {
    const response = await fetch(url + "/api/settings", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value),
    });
    return { status: response.status, data: await response.json() };
  };

  assert.deepEqual((await get("/api/pasted-images")).images, [`${firstGallery}/one.png`]);
  for (const [panel, presets] of Object.entries(localPresets)) {
    assert.deepEqual((await get(`/api/bootstrap?panel=${panel}`)).presets, presets);
  }
  const defaults = await get("/api/setup");
  assert.equal(defaults.rememberInputs, true);
  assert.equal(defaults.startupWorkspace, "generation");
  assert.equal(defaults.generateShortcut, true);
  assert.equal(defaults.simplifyQueue, false);
  assert.equal(defaults.normalizeLoraNames, true);
  assert.equal(defaults.autoFillLoras, false);
  const patches = await Promise.all([save({ theme: "light" }), save({ loraFolders: { global: false, folders: { krea2: "KREA\\nested" } } })]);
  assert.deepEqual(patches.map(({ status }) => status), [200, 200]);
  const loraFolders = { global: false, folders: { krea2: "KREA/nested" } };
  assert.deepEqual(JSON.parse(await readFile(progressFile, "utf8")), { ...original, theme: "light", loraFolders });
  assert.deepEqual((await get("/api/bootstrap")).catalog.loraChoices, ["KREA/nested/other.safetensors"]);

  const storage = { tabs: { post: { inputFolder: "", outputFolder: "Projects/Review", prefix: "Approved" } }, galleryFolder: secondGallery };
  assert.deepEqual(await save({ storage: { tabs: { post: { outputFolder: "Projects\\Review", prefix: "Approved" } }, galleryFolder: secondGallery } }),
    { status: 200, data: { ...settingsDefaults, theme: "light", rememberInputs: true, saveOutputMetadata: true, startupWorkspace: "generation", generateShortcut: true, simplifyQueue: false, normalizeLoraNames: true, autoFillLoras: false, loraFolders, storage } });
  assert.deepEqual((await get("/api/pasted-images")).images, [`${secondGallery}/two.png`]);
  assert.deepEqual((await get("/api/setup/storage")).storage, storage);
  const setup = await get("/api/setup");
  assert.equal(setup.onboarding, undefined);
  assert.equal(setup.theme, "light");
  assert.deepEqual(setup.preferences, original.preferences);

  const saved = await readFile(progressFile, "utf8");
  assert.deepEqual(JSON.parse(saved), { ...original, theme: "light", loraFolders, storage });
  assert.equal((await save({ theme: "system" })).status, 400);
  assert.equal((await save({ loraFolders: { global: false, folders: { krea2: "../other" } } })).status, 400);
  assert.equal((await save({ storage: { tabs: { post: { outputFolder: "../other" } } } })).status, 400);
  assert.equal((await save({ theme: "midnight", storage: { galleryFolder: "missing" } })).status, 400);
  assert.equal((await save({ rememberInputs: "false" })).status, 400);
  for (const invalid of [
    { startupWorkspace: "unknown" }, { visibleWorkspaces: [] }, { visibleWorkspaces: ["video", "video"] },
    { visibleWorkspaces: ["unknown"] }, { visibleWorkspaces: "edit" }, { recentSavesLimit: 999 }, { recentSavesLimit: "8" },
    { rememberPrompts: 0 }, { rememberMedia: "no" }, { rememberInputs: false, rememberPrompts: true },
    { desktopNotifications: "yes" }, { reduceAnimations: "no" }, { freeVram: "0" },
  ]) assert.equal((await save(invalid)).status, 400, JSON.stringify(invalid));
  assert.equal((await save({ generateShortcut: "false" })).status, 400);
  assert.equal((await save({ simplifyQueue: "false" })).status, 400);
  assert.equal((await save({ normalizeLoraNames: "false" })).status, 400);
  assert.equal((await save({ autoFillLoras: "true" })).status, 400);
  assert.equal(await readFile(progressFile, "utf8"), saved);
  assert.deepEqual((await get("/api/pasted-images")).images, [`${secondGallery}/two.png`]);

  const choices = { rememberInputs: false, startupWorkspace: "last", generateShortcut: false, simplifyQueue: true, normalizeLoraNames: false, autoFillLoras: true };
  assert.deepEqual(await save(choices),
    { status: 200, data: { ...settingsDefaults, theme: "light", ...choices, rememberPrompts: false, rememberMedia: false, saveOutputMetadata: true, loraFolders, storage } });
  const updated = await get("/api/setup");
  for (const [key, value] of Object.entries(choices)) assert.equal(updated[key], value);
  assert.deepEqual(JSON.parse(await readFile(progressFile, "utf8")), { ...JSON.parse(saved), ...choices });
  const extra = { startupWorkspace: "video", visibleWorkspaces: ["video", "post"], rememberPrompts: true,
    reduceAnimations: true, desktopNotifications: true, recentSavesLimit: 16, freeVram: "15" };
  assert.equal((await save(extra)).status, 200);
  const changed = await get("/api/setup");
  for (const [key, value] of Object.entries(extra)) assert.deepEqual(changed[key], value);
  assert.match(await (await fetch(url + "/")).text(), /<html [^>]*data-reduce-animations/);
  assert.equal(changed.rememberMedia, false);
  assert.equal((await save({ visibleWorkspaces: ["post"] })).data.startupWorkspace, "post");
  assert.equal((await save({ rememberInputs: false })).data.rememberPrompts, false);
});

test("output metadata uses the normal saver by default and can be disabled for images and video", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "framefield-output-metadata-"));
  const progressFile = join(directory, "onboarding.json");
  const studio = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, setupProgressFile: progressFile });
  await once(studio.listen(0, "127.0.0.1"), "listening");
  const url = `http://127.0.0.1:${studio.address().port}`;
  const request = async (path, data) => {
    const response = await fetch(url + path, data === undefined ? undefined : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    return { status: response.status, data: await response.json() };
  };
  const imageWithoutMetadata = "ArcshiftSaveImageWithoutMetadata";
  const videoWithoutMetadata = "ArcshiftSaveVideoWithoutMetadata";
  const jobs = [];
  t.after(async () => {
    mock.setNodeError(imageWithoutMetadata, null);
    for (const id of jobs) await request("/api/cancel", { id });
    const closed = once(studio, "close");
    studio.close(); studio.closeAllConnections(); await closed;
    await rm(progressFile, { force: true });
    await rm(join(directory, "workspace.json"), { force: true });
    await rmdir(directory);
  });
  const image = { ...DEFAULTS, prompt: "A quiet sunlit room" };
  const video = { ...VIDEO_DEFAULTS, panel: "video", mode: "t2va", prompt: image.prompt };
  const approve = async (settings, saver, filename) => {
    const generated = await request("/api/generate", settings);
    assert.equal(generated.status, 200, generated.data.error);
    const { id } = generated.data;
    jobs.push(id);
    const job = mock.jobs.get(id);
    assert.equal(job.graph["69"].class_type, saver);
    job.status = "approval";
    const review = (await request(`/api/jobs/${id}`)).data;
    assert.equal(review.status, "approval");
    const decision = await request("/api/decision", { id, requestId: review.approval.request_id, decision: "accept" });
    assert.equal(decision.status, 200);
    const saved = (await request(`/api/jobs/${id}`)).data;
    assert.equal(saved.status, "saved");
    assert.equal(saved.images[0].filename, filename);
    return job.graph["69"].inputs;
  };

  assert.equal((await request("/api/setup")).data.saveOutputMetadata, true);
  const normalInputs = await approve(image, "ArcshiftSaveImageMinimal", "approved.png");
  assert.equal((await request("/api/settings", { saveOutputMetadata: "false" })).status, 400);
  const disabled = await request("/api/settings", { saveOutputMetadata: false });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.data.saveOutputMetadata, false);
  assert.equal((await request("/api/setup")).data.saveOutputMetadata, false);
  assert.deepEqual(await approve(image, imageWithoutMetadata, "approved.png"), normalInputs);
  await approve(video, videoWithoutMetadata, "approved.mp4");

  mock.setNodeError(imageWithoutMetadata, 200);
  const firstCall = mock.calls.length;
  const missing = await request("/api/generate", image);
  assert.equal(missing.status, 409);
  assert.match(missing.data.error, /Restart ComfyUI/);
  assert.equal(mock.calls.slice(firstCall).some(({ path }) => path === "/prompt"), false);
  assert.equal((await request("/api/settings", { saveOutputMetadata: true })).data.saveOutputMetadata, true);
  await approve(image, "ArcshiftSaveImageMinimal", "approved.png");
});

test("goal-based onboarding checks the whole workflow and preserves completed settings when reopened", async (t) => {
  const studio = createApp({
    comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, onboardingPreview: true,
    resolveStoragePaths: async () => ({}),
  });
  await once(studio.listen(0, "127.0.0.1"), "listening");
  t.after(async () => {
    mock.missingNodes.delete("MiniMaxH3ImageToVideo");
    mock.missingNodes.delete("MiniMaxChunkFeedForward");
    const closed = once(studio, "close");
    studio.close();
    studio.closeAllConnections();
    await closed;
  });
  const base = `http://127.0.0.1:${studio.address().port}`;
  const post = (path, data) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const get = async (path) => (await fetch(base + path)).json();
  const finish = (data) => post("/api/setup/finish", data);
  const plan = { stage: "workspaces", goals: ["video"], selections: { "h3-video": h3VideoFiles.map(({ id }) => id) } };
  assert.equal((await finish(plan)).status, 409);
  await post("/api/setup/hardware", {});
  const endpoint = "/api/setup/image-models?stage=workspaces&goal=video";
  assert.equal((await fetch(base + endpoint + "&goal=unknown")).status, 400);
  assert.equal((await post(endpoint, { files: ["krea2-model"] })).status, 400);
  assert.equal((await finish({ ...plan, selections: { krea2: ["krea2-vae"] } })).status, 400);
  assert.equal((await finish({ ...plan, goals: ["video-edit"], selections: { "video-edit": ["h3-video-vae"] } })).status, 409,
    "one installed VAE cannot make Video Edit ready");
  mock.missingNodes.add("MiniMaxH3ImageToVideo");
  assert.equal((await finish(plan)).status, 409);
  mock.missingNodes.delete("MiniMaxH3ImageToVideo");
  mock.missingNodes.add("MiniMaxChunkFeedForward");
  const { packs } = await get(endpoint);
  assert.deepEqual(packs.map(({ id }) => id), ["h3-video", "h3-reference"]);
  assert.deepEqual(packs[0].missing, []);
  assert.equal(packs[0].nodePacks.find(({ feature }) => feature === "Low VRAM").installed, false);
  assert.equal((await (await finish(plan)).json()).stage, "loras");
  const loraFolders = { global: false, folders: { "h3-video": "Video" } };
  await finish({ stage: "loras", loraFolders });
  await finish({ stage: "storage", storage: { tabs: { video: { prefix: "First" } } } });
  await finish({ stage: "theme", theme: "retrowave" });
  await post("/api/settings", { generateShortcut: false, rememberInputs: false });
  const before = await get("/api/setup");
  assert.equal(before.onboarding, undefined);
  assert.equal(before.preferences.video.model, h3VideoBase);
  assert.equal((await get("/api/bootstrap?panel=video")).defaults.lowVram, false);
  const revisit = { stage: "workspaces", goals: ["post"], selections: { post: [] } };
  assert.equal((await finish({ ...revisit, theme: "invalid" })).status, 400);
  assert.deepEqual(await get("/api/setup"), before);
  assert.equal((await (await finish(revisit)).json()).stage, "complete");
  const after = await get("/api/setup");
  assert.deepEqual(after, { ...before, goals: ["post"] });
  assert.equal((await get("/api/setup/storage")).storage.tabs.video.prefix, "First");
});

test("the onboarding preview simulates setup without touching the normal service or libraries", async (t) => {
  const preview = await startOnboardingPreview();
  t.after(async () => { const closed = once(preview, "close"); preview.close(); preview.closeAllConnections(); await closed; });
  const url = `http://127.0.0.1:${preview.address().port}`;
  assert.notEqual(url, origin);
  const requests = mock.calls.length;
  const get = async (path) => (await fetch(url + path)).json();
  const setup = await get("/api/setup");
  assert.equal(setup.connected, false);
  assert.equal(setup.portable, false);
  assert.equal(setup.needsSetup, true);
  assert.notEqual(setup.comfyUrl, `http://127.0.0.1:${mock.server.address().port}`);
  const bootstrap = await get("/api/bootstrap");
  assert.equal(bootstrap.catalog, null);
  assert.equal(bootstrap.comfyUrl, setup.comfyUrl);
  assert.ok(Object.values(await get("/api/presets")).every((entries) => entries.length === 0));
  assert.deepEqual(await get("/api/character/profiles"), { profiles: [] });
  assert.deepEqual(await get("/api/character-swap/profiles"), { profiles: [] });
  assert.deepEqual((await get("/api/pasted-images")).images, []);
  const { installations } = await get("/api/setup/installations");
  assert.deepEqual(installations, ["C:\\AI\\ComfyUI_windows_portable"]);
  const configure = (directory) => fetch(url + "/api/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ directory }),
  });
  const invalid = await configure("");
  assert.equal(invalid.status, 400);
  await invalid.body?.cancel();
  assert.equal((await get("/api/setup")).needsSetup, true);
  const saved = await configure(installations[0]);
  assert.equal(saved.ok, true);
  assert.deepEqual(await saved.json(), { installation: installations[0] });
  const deadline = Date.now() + 5000;
  let state;
  do {
    state = await get("/api/setup");
    if (state.connected) break;
    await delay(50);
  } while (Date.now() < deadline);
  assert.equal(state.connected, true);
  assert.equal(state.installation, installations[0]);
  assert.equal(state.needsSetup, false);
  assert.equal(state.onboarding, "hardware");
  const { hardware, simulated } = await get("/api/setup/hardware");
  assert.equal(simulated, true);
  assert.equal(hardware.vram, 24 * 1024 ** 3);
  assert.equal(hardware.ram, 64 * 1024 ** 3);
  const post = (path, data) => fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  assert.equal((await post("/api/setup/hardware", {})).status, 200);
  assert.equal((await get("/api/setup")).onboarding, "models");
  const { packs } = await get("/api/setup/image-models?stage=models&locate=1");
  assert.deepEqual(packs.map(({ id }) => id), ["krea2", "h3-image"]);
  const selected = ["krea2-official", ...h3ImageFileIds];
  const file = (packs, id) => packs.flatMap((pack) => pack.files).find((file) => file.id === id);
  assert.equal(file(packs, "krea2-official").filename, officialKreaModels[0]);
  assert.deepEqual(packs[1].files.map(({ id }) => id), h3ImageFileIds);
  assert.equal(file(packs, characterSwapLoraId), undefined);
  const swapPath = "/api/setup/image-models?stage=character-swap";
  const swapModels = await get(swapPath);
  assert.deepEqual(swapModels.packs.map(({ id }) => id), ["character-swap"]);
  assert.deepEqual(swapModels.packs[0].files.map(({ id }) => id), [...h3ImageFileIds, characterSwapLoraId]);
  assert.equal(file(swapModels.packs, characterSwapLoraId).installed, false);
  const incomplete = await post("/api/setup/finish", { files: selected });
  assert.equal(incomplete.status, 409);
  const invalidFiles = await post("/api/setup/image-models", { files: [...selected, "unknown"] });
  assert.equal(invalidFiles.status, 400);
  assert.equal((await post("/api/setup/image-models", { files: [characterSwapLoraId] })).status, 400);
  const simulatedDownload = await post("/api/setup/image-models", { files: selected });
  assert.equal(simulatedDownload.status, 200);
  let download = await simulatedDownload.json();
  for (const id of selected) {
    const pending = file(download.packs, id);
    assert.equal(pending.installed, false);
    assert.ok(pending.progress >= 0 && pending.progress < 100);
  }
  const downloadsDeadline = Date.now() + 5000;
  do {
    await delay(100);
    download = await get("/api/setup/image-models");
  } while (Date.now() < downloadsDeadline && !selected.every((id) => file(download.packs, id).installed));
  for (const id of selected) {
    assert.equal(file(download.packs, id).progress, 100);
    assert.equal(file(download.packs, id).simulated, true);
  }
  assert.equal(file(download.packs, "krea2-model").installed, false);
  assert.equal(file(download.packs, "krea2-model").progress, undefined);
  const deferredSwapModels = await get(swapPath);
  assert.ok(h3ImageFileIds.every((id) => file(deferredSwapModels.packs, id).installed));
  assert.equal(file(deferredSwapModels.packs, characterSwapLoraId).installed, false);
  assert.equal(file(deferredSwapModels.packs, characterSwapLoraId).progress, undefined);
  const swap = await get("/api/bootstrap?panel=character-swap");
  assert.equal(swap.modelSetup.stage, "character-swap");
  assert.equal(swap.modelSetup.packId, "character-swap");
  assert.deepEqual(swap.modelSetup.fileIds, [characterSwapLoraId]);
  assert.deepEqual(await (await post("/api/setup/finish", { files: selected })).json(), { ok: true, stage: "edit", preferences: {} });
  assert.equal((await get("/api/setup")).onboarding, "edit");
  assert.deepEqual((await get("/api/setup/image-models")).selected, selected);

  const editPath = "/api/setup/image-models?stage=edit";
  const edit = await get(editPath);
  assert.deepEqual(edit.packs.map(({ id }) => id), ["klein", "h3-image", "qwen-image-2.1"]);
  assert.equal(file(edit.packs, "klein-model").filename, officialKlein);
  assert.deepEqual(edit.packs[1].files.map(({ id }) => id), h3ImageFileIds);
  assert.ok(edit.packs[1].files.every(({ installed }) => installed));
  assert.equal(file(edit.packs, characterSwapLoraId), undefined);
  assert.equal(file(edit.packs, "klein-model").installed, false);
  assert.equal((await post(editPath, { files: [characterSwapLoraId] })).status, 400);
  const editSelection = { stage: "edit", files: h3ImageFileIds };
  assert.deepEqual(await (await post("/api/setup/finish", editSelection)).json(), { ok: true, stage: "video", preferences: {} });
  assert.equal((await get("/api/setup")).onboarding, "video");
  const video = await get("/api/setup/image-models?stage=video");
  assert.deepEqual(video.packs.map(({ id }) => id), ["h3-video"]);
  assert.equal(file(video.packs, "h3-image-text-encoder").installed, true);
  assert.equal(file(video.packs, "h3-video-model").installed, false);
  assert.deepEqual(await (await post("/api/setup/finish", { stage: "video", files: [] })).json(), { ok: true, stage: "loras", preferences: {} });
  assert.deepEqual(await get("/api/setup/lora-folders"), { folders: [] });
  const global = { stage: "loras", loraFolders: { global: true, folders: {} } };
  assert.deepEqual(await (await post("/api/setup/finish", global)).json(), { ok: true, stage: "storage", preferences: {} });
  assert.equal((await get("/api/setup/storage")).simulated, true);
  assert.deepEqual(await (await post("/api/setup/storage/open-folder", { type: "output" })).json(), { opened: false, simulated: true });
  assert.deepEqual(await (await post("/api/setup/finish", { stage: "storage", storage: {} })).json(), { ok: true, stage: "theme", preferences: {} });
  assert.deepEqual(await (await post("/api/setup/finish", { stage: "theme", theme: "midnight" })).json(),
    { ok: true, stage: "complete", preferences: {}, theme: "midnight" });
  assert.equal((await get("/api/setup")).theme, "midnight");
  assert.equal((await get("/api/setup")).onboarding, undefined);
  const storage = { tabs: { post: { inputFolder: "", outputFolder: "Review", prefix: "" } }, galleryFolder: "Demo" };
  const settings = { theme: "retrowave", rememberInputs: false, saveOutputMetadata: false, startupWorkspace: "last", generateShortcut: false,
    loraFolders: { global: false, folders: { krea2: "Demo" } }, storage };
  const updated = await post("/api/settings", settings);
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ...settingsDefaults, ...settings, rememberPrompts: false, rememberMedia: false, simplifyQueue: false, normalizeLoraNames: true, autoFillLoras: false });
  assert.equal((await get("/api/setup")).theme, settings.theme);
  assert.equal((await get("/api/setup")).rememberInputs, false);
  assert.deepEqual((await get("/api/setup/storage")).storage, storage);
  assert.equal((await get("/api/setup")).onboarding, undefined);
  const normalSetup = (await call("/api/setup")).data;
  assert.equal(normalSetup.loraFolders, undefined);
  assert.equal(normalSetup.rememberInputs, true);
  assert.equal(normalSetup.saveOutputMetadata, true);
  assert.equal(normalSetup.startupWorkspace, "generation");
  assert.equal(normalSetup.generateShortcut, true);
  for (const path of ["/api/restart", "/api/shutdown", "/api/presets"]) {
    const response = await fetch(url + path, { method: "POST" });
    assert.equal(response.status, 403);
    await response.body?.cancel();
  }
  const modelResponse = await fetch(url + "/api/enhance/models");
  assert.equal(modelResponse.status, 403);
  await modelResponse.body?.cancel();
  assert.equal(mock.calls.length, requests + 1);
});

test("the live onboarding preview uses ComfyUI and disk data with simulated downloads", async (t) => {
  const temporary = await realpath(tmpdir());
  const directory = await mkdtemp(join(temporary, "framefield-live-onboarding-"));
  t.after(async () => {
    const target = await realpath(directory);
    assert.equal(dirname(target), temporary);
    await rm(target, { recursive: true, force: true });
  });
  const paths = Object.fromEntries(["input", "output", "models"].map((kind) => [kind, join(directory, kind)]));
  const h3Image = GENERATION_PACKS.find(({ id }) => id === "h3-image");
  const existing = h3Image.files.find(({ id }) => id === "h3-image-model");
  const missing = h3Image.files.find(({ id }) => id === "h3-image-vae");
  const installedPath = join(paths.models, existing.folder, existing.filename);
  const downloadedPath = join(paths.models, missing.folder, missing.filename);
  await Promise.all([mkdir(dirname(installedPath), { recursive: true }),
    mkdir(join(paths.models, "loras", "Local library", "Empty folder"), { recursive: true }),
    mkdir(join(paths.input, "pasted"), { recursive: true }), mkdir(paths.output)]);
  await writeFile(installedPath, "installed");

  const comfyUrl = `http://127.0.0.1:${mock.server.address().port}`;
  const configured = [];
  let installation = null;
  const preview = await startOnboardingPreview({
    comfyUrl,
    resolveStoragePaths: async () => paths,
    setup: {
      installation: async () => installation,
      findInstallations: async () => [directory],
      configure: async (folder, upstream) => { configured.push([folder, upstream]); installation = folder; return folder; },
    },
  });
  t.after(async () => { const closed = once(preview, "close"); preview.close(); preview.closeAllConnections(); await closed; });
  const url = `http://127.0.0.1:${preview.address().port}`;
  const get = async (path) => (await fetch(url + path)).json();
  const post = (path, data) => fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  assert.equal((await get("/api/setup")).needsSetup, true);
  assert.deepEqual((await get("/api/setup/installations")).installations, [directory]);
  assert.equal((await post("/api/setup", { directory })).status, 200);
  assert.deepEqual(configured, [[directory, comfyUrl + "/"]]);
  const setup = await get("/api/setup");
  assert.equal(setup.connected, true);
  assert.equal(setup.onboarding, "hardware");
  assert.equal(setup.comfyUrl, comfyUrl);

  const { hardware, simulated } = await get("/api/setup/hardware");
  assert.equal(simulated, false);
  assert.equal(hardware.gpu, null);
  assert.ok(Number.isSafeInteger(hardware.disk));
  assert.equal((await post("/api/setup/hardware", {})).status, 200);
  const { folders } = await get("/api/setup/lora-folders");
  assert.ok(folders.includes("KREA"));
  assert.ok(folders.includes("Local library"));
  assert.ok(folders.every((folder) => !folder.includes("/")));
  const storage = await get("/api/setup/storage");
  assert.equal(storage.simulated, false);
  assert.equal(storage.input, paths.input);
  assert.equal(storage.output, paths.output);
  assert.deepEqual(storage.inputFolders, ["pasted"]);
  assert.equal(storage.galleryDefault, "pasted");

  const endpoint = "/api/setup/image-models";
  const file = (data, id) => data.packs.flatMap(({ files }) => files).find((item) => item.id === id);
  let models = await get(endpoint);
  assert.equal(models.simulated, true);
  assert.equal(file(models, existing.id).location, existing.filename);
  assert.equal(file(models, existing.id).installed, true);
  assert.equal(file(models, missing.id).installed, false);
  assert.equal((await post(endpoint, { files: [missing.id] })).status, 200);
  const deadline = Date.now() + 5000;
  do {
    await delay(100);
    models = await get(endpoint);
  } while (Date.now() < deadline && !file(models, missing.id).installed);
  assert.equal(file(models, missing.id).progress, 100);
  assert.equal(file(models, missing.id).simulated, true);
  assert.equal(file(models, existing.id).progress, undefined);
  assert.equal(file(await get(endpoint + "?stage=edit"), missing.id).installed, true);
  assert.equal((await post("/api/setup/finish", { files: [missing.id] })).status, 200);
  await assert.rejects(stat(downloadedPath), { code: "ENOENT" });
  const originalModels = CATALOG.models;
  const editEndpoint = endpoint + "?stage=edit";
  const qwenId = "qwen-image-2.1-model";
  try {
    CATALOG.models = [...originalModels.filter((name) => name !== QWEN_EDIT_DEFAULTS.model), "qwen_image_2.1_bf16.safetensors"];
    const compatible = file(await get(editEndpoint), qwenId);
    assert.equal(compatible.location, "qwen_image_2.1_bf16.safetensors");
    assert.equal(compatible.installed, false);
    assert.equal((await post("/api/setup/finish", { stage: "edit", files: [qwenId] })).status, 200);
    const download = await post(editEndpoint, { files: [qwenId] });
    assert.equal(download.status, 200);
    assert.ok(Number.isFinite(file(await download.json(), qwenId).progress));
  } finally {
    CATALOG.models = originalModels;
  }
  assert.equal((await post("/api/setup/finish", { stage: "video", files: [] })).status, 200);
  const loraFolders = { global: false, folders: { krea2: "KREA/nested" } };
  assert.equal((await post("/api/setup/finish", { stage: "loras", loraFolders })).status, 200);
  const saveStorage = (storage) => post("/api/setup/finish", { stage: "storage", storage });
  assert.equal((await saveStorage({ galleryFolder: "missing" })).status, 400);
  assert.equal((await saveStorage({ galleryFolder: "pasted", tabs: { post: { outputFolder: "Review" } } })).status, 200);
  assert.equal((await post("/api/setup/finish", { stage: "theme", theme: "retrowave" })).status, 200);
  const saved = await get("/api/setup/storage");
  assert.equal(saved.storage.tabs.post.outputFolder, "Review");
  assert.deepEqual(saved.loraFolders, loraFolders);
  assert.equal((await get("/api/setup")).theme, "retrowave");
  await assert.rejects(stat(join(paths.output, "Review")), { code: "ENOENT" });
  const generation = await post("/api/generate", DEFAULTS);
  assert.equal(generation.status, 403);
  await generation.body?.cancel();
});

test("a failed Character Swap LoRA download does not block H3 onboarding and can be retried on its own", async (t) => {
  const temporary = await realpath(tmpdir());
  const models = await mkdtemp(join(temporary, "framefield-model-download-"));
  const requests = [];
  let lora;
  const studio = createApp({
    comfyUrl: `http://127.0.0.1:${mock.server.address().port}`,
    onboardingPreview: true,
    downloadModels: true,
    resolveStoragePaths: async () => ({ models }),
    modelDownloadFetch: async (url) => {
      requests.push(url);
      if (requests.length === 1) return new Response(null, { status: 503 });
      let remaining = lora.bytes;
      const block = new Uint8Array(1024 * 1024);
      return new Response(new ReadableStream({
        pull(controller) {
          const length = Math.min(remaining, block.length);
          controller.enqueue(block.subarray(0, length));
          remaining -= length;
          if (!remaining) controller.close();
        },
      }));
    },
  });
  await once(studio.listen(0, "127.0.0.1"), "listening");
  t.after(async () => {
    const closed = once(studio, "close");
    studio.close(); studio.closeAllConnections(); await closed;
    const directory = await realpath(models);
    assert.equal(dirname(directory), temporary);
    await rm(directory, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${studio.address().port}`;
  const swapPath = "/api/setup/image-models?stage=character-swap";
  const getSwap = async () => {
    const response = await fetch(url + swapPath);
    assert.equal(response.status, 200);
    return response.json();
  };
  const post = (path, data) => fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const file = (data) => data.packs[0].files.find(({ id }) => id === characterSwapLoraId);
  async function waitForStatus(status) {
    const deadline = Date.now() + 5000;
    let current;
    do {
      current = file(await getSwap());
      if (current.downloadStatus === status) return current;
      await delay(50);
    } while (Date.now() < deadline);
    assert.equal(current.downloadStatus, status);
  }
  const initial = await getSwap();
  assert.equal(initial.simulated, false);
  assert.equal(initial.downloadAvailable, true);
  lora = file(initial);
  assert.equal(lora.installed, false);
  const target = join(models, lora.folder, ...lora.filename.split(/[\\/]/));
  for (const model of initial.packs[0].files.filter(({ id }) => h3ImageFileIds.includes(id))) {
    const path = join(models, model.folder, ...model.filename.split(/[\\/]/));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "installed");
  }

  for (const selection of [{ files: ["https://example.com/model.safetensors"] }, { files: [], packs: ["character-swap"] }]) {
    const invalid = await post(swapPath, selection);
    assert.equal(invalid.status, 400);
    await invalid.body?.cancel();
  }
  assert.equal(requests.length, 0);

  const selection = { files: [characterSwapLoraId] };
  assert.equal((await (await post(swapPath, selection)).json()).simulated, false);
  assert.match((await waitForStatus("failed")).downloadError, /503/);
  const calls = mock.calls.length;
  const progress = await (await fetch(url + "/api/setup/image-models?stage=workspaces&goal=character&progress=1")).json();
  assert.equal(progress.progress[characterSwapLoraId].downloadStatus, "failed");
  assert.equal(mock.calls.length, calls, "polling the download queue does not query ComfyUI");
  await assert.rejects(stat(target), { code: "ENOENT" });
  assert.equal((await post("/api/setup/hardware", {})).status, 200);
  for (const [stage, next] of [["models", "edit"], ["edit", "video"]]) {
    const finish = await post("/api/setup/finish", { stage, files: h3ImageFileIds });
    assert.equal(finish.status, 200);
    assert.equal((await finish.json()).stage, next);
  }
  assert.equal(requests.length, 1);

  assert.equal((await (await post(swapPath, selection)).json()).downloadAvailable, true);
  const installed = await waitForStatus("complete");
  assert.equal(installed.installed, true);
  assert.equal(installed.progress, 100);
  assert.equal((await stat(target)).size, lora.bytes);
  assert.equal(requests.length, 2);
  const loraFilename = lora.filename.split(/[\\/]/).at(-1);
  assert.ok(requests.every(({ hostname, pathname }) => hostname === "huggingface.co" && pathname.includes("/resolve/")
    && decodeURIComponent(pathname).endsWith("/" + loraFilename)));
});

test("Image Enhance lists distinct language models on the configured loopback server", async (t) => {
  const lmStudio = createServer((request, response) => {
    assert.equal(request.url, "/api/v1/models");
    response.end(JSON.stringify({ models: [
      { type: "llm", key: "other-text" }, { type: "embedding", key: "embeddings" },
      { type: "llm", key: "first-vision" }, { type: "llm", key: "other-text" },
    ] }));
  });
  lmStudio.listen(0, "127.0.0.1"); await once(lmStudio, "listening");
  t.after(() => lmStudio.close());
  const port = lmStudio.address().port;
  assert.deepEqual(await call(`/api/enhance/models?host=127.0.0.1&port=${port}`), { status: 200, data: { models: ["first-vision", "other-text"] } });
  assert.equal((await call(`/api/enhance/models?host=example.com&port=${port}`)).status, 400);
});

test("catalog failures identify the node that returned the error", async () => {
  mock.setNodeError("UNETLoader", 500);
  try {
    const result = (await call("/api/bootstrap?panel=edit")).data;
    assert.equal(result.catalog, null);
    assert.match(result.connectionError, /UNETLoader.*HTTP 500/);
  } finally { mock.setNodeError("UNETLoader", null); }
});

test("generar, recuperar progreso, recargar aprobación y aprobar guarda por el nodo original", async () => {
  const generated = await generate();
  assert.equal(generated.status, 200);
  const id = generated.data.id;
  assert.ok(mock.jobs.get(id).graph["47"]);
  let state = await call(`/api/jobs/${id}`);
  assert.equal(state.data.status, "running");
  assert.equal(state.data.step, 3);
  mock.jobs.get(id).status = "approval";
  state = await call(`/api/jobs/${id}`);
  assert.equal(state.data.status, "approval");
  assert.match(state.data.approval.images[0].url, /^\/api\/image\?/);
  const repeated = await call(`/api/jobs/${id}`);
  assert.equal(repeated.data.approval.request_id, state.data.approval.request_id);
  const decision = await call("/api/decision", { id, requestId: state.data.approval.request_id, decision: "accept" });
  assert.equal(decision.status, 200);
  state = await call(`/api/jobs/${id}`);
  assert.equal(state.data.status, "saved");
  assert.equal(state.data.images[0].filename, "approved.png");
  const image = await fetch(origin + state.data.images[0].url);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/svg+xml");
});

test("approval routes still review a pending job from either previous addon", async () => {
  for (const approval of ["FramefieldImageApproval", "LMStudioImageApproval"]) {
    const built = await generate();
    assert.equal(built.status, 200);
    const { id } = built.data;
    const job = mock.jobs.get(id);
    job.graph["47"].class_type = approval;
    job.status = "approval";
    const review = await call(`/api/jobs/${id}`);
    assert.equal(review.data.status, "approval");
    assert.equal(review.data.approval.animationPrompt, "A quiet sunlit room");
    const decision = await call("/api/decision", { id, requestId: review.data.approval.request_id, decision: "accept" });
    assert.equal(decision.status, 200);
    assert.equal((await call(`/api/jobs/${id}`)).data.status, "saved");
  }
});

test("auto approve saves explicitly opted-in images and videos through the Arcshift review gate without a browser", async (t) => {
  const pendingPath = "/arcshift/image-approval/pending";
  const decisionPath = "/arcshift/image-approval/decision";
  const firstCall = mock.calls.length;
  const jobs = [];
  t.after(async () => {
    for (const id of jobs) await call("/api/cancel", { id });
  });
  const queuedId = (result) => {
    assert.equal(result.status, 200);
    jobs.push(result.data.id);
    return result.data.id;
  };
  const waitFor = async (condition, label) => {
    const deadline = Date.now() + 4000;
    while (!condition()) {
      assert.ok(Date.now() < deadline, label);
      await delay(20);
    }
  };
  const fixedSeed = { autoApprove: true, randomSeed: false, seed: 201 };
  const canceled = queuedId(await generate(fixedSeed));
  const manual = queuedId(await generate());
  const first = queuedId(await generate({ ...fixedSeed, lmEnabled: true, lm: { ...DEFAULTS.lm, model: "other-text" } }));
  const video = queuedId(await call("/api/generate", {
    ...VIDEO_DEFAULTS, panel: "video", mode: "t2va", prompt: "A quiet sunlit room",
  }));
  const repeated = queuedId(await generate(fixedSeed));
  assert.equal(mock.jobs.get(canceled).status, "running");
  assert.equal((await call("/api/cancel", { id: canceled })).status, 200);
  assert.equal(mock.jobs.get(canceled).status, "discarded");

  for (const [manualId, autoId] of [[manual, first], [video, repeated]]) {
    const manualJob = mock.jobs.get(manualId);
    assert.equal(manualJob.status, "running");
    manualJob.status = "approval";
    const start = mock.calls.length;
    await waitFor(() => mock.calls.slice(start).some(({ path }) => path === pendingPath), "The server checks for automatic approvals independently");
    assert.equal((await call(`/api/jobs/${manualId}`)).data.status, "approval");
    await call("/api/cancel", { id: manualId });
    const autoJob = mock.jobs.get(autoId);
    assert.equal(autoJob.status, "running");
    assert.equal(autoJob.graph["47"].class_type, "ArcshiftImageApproval");
    assert.deepEqual(autoJob.graph["69"].inputs.images, ["47", 0]);
    assert.equal(autoJob.graph["2"].inputs.seed, fixedSeed.seed);
    if (autoId === first) autoJob.enhancedPrompt = "An airy room with sunlit curtains.";
    autoJob.status = "approval";
    await waitFor(() => autoJob.status === "saved", "The server accepts the image without a browser request");
    const saved = (await call(`/api/jobs/${autoId}`)).data;
    assert.equal(saved.enhancedPrompt, autoJob.enhancedPrompt);
    assert.equal(saved.status, "saved");
    assert.equal(saved.images[0].filename, "approved.png");
  }
  const automaticVideo = queuedId(await call("/api/generate", {
    ...VIDEO_DEFAULTS, panel: "video", mode: "t2va", prompt: "A quiet sunlit room", autoApprove: true,
  }));
  const clip = mock.jobs.get(automaticVideo);
  clip.status = "approval";
  await waitFor(() => clip.status === "saved", "The server accepts the video without a browser request");
  assert.equal((await call("/api/jobs/" + automaticVideo)).data.status, "saved");
  assert.deepEqual(mock.calls.slice(firstCall).filter(({ path }) => path === decisionPath).map(({ data }) => data), [
    { request_id: mock.jobs.get(first).approvalId, decision: "accept" },
    { request_id: mock.jobs.get(repeated).approvalId, decision: "accept" },
    { request_id: clip.approvalId, decision: "accept" },
  ]);
});

test("descartar y cancelar no guardan y una aprobación ajena no se acepta", async () => {
  const prompt = "A quiet sunlit room with an open window.";
  const generated = await generate({
    prompt, lmEnabled: true, lm: { ...DEFAULTS.lm, model: "other-text", temperature: 0.26, randomSeed: true },
    finishEnabled: true, finish: { ...DEFAULTS.finish, randomSeed: true },
  });
  const id = generated.data.id;
  const job = mock.jobs.get(id); job.status = "approval";
  assert.equal(job.graph["36"].inputs.model_identifier, "other-text");
  assert.deepEqual(job.graph["47"].inputs.enhanced_prompt, ["36", 0]);
  job.enhancedPrompt = "An airy room, the open window framed by sunlit curtains.";
  assert.equal(job.graph["36"].inputs.temperature, 0.26);
  assert.equal(generated.data.lmSeed, job.graph["36"].inputs.seed);
  assert.equal(generated.data.finishSeed, job.graph["48"].inputs.seed);
  const review = await call(`/api/jobs/${id}`);
  assert.equal(review.data.approval.animationPrompt, prompt);
  assert.equal(review.data.enhancedPrompt, job.enhancedPrompt);
  const alien = await call("/api/decision", { id: "other-job", requestId: job.approvalId, decision: "accept" });
  assert.equal(alien.status, 409);
  assert.equal(job.status, "approval");
  const denied = await call("/api/decision", { id, requestId: job.approvalId, decision: "deny" });
  assert.equal(denied.status, 200);
  const state = await call(`/api/jobs/${id}`);
  assert.equal(state.data.status, "discarded");
  assert.equal(state.data.images, undefined);
  const another = await generate();
  const canceled = await call("/api/cancel", { id: another.data.id });
  assert.equal(canceled.status, 200);
  assert.equal(mock.calls.findLast((call) => call.path === "/interrupt").data.prompt_id, another.data.id);
  await call("/api/cancel", { id: "not-running" });
  assert.equal(mock.jobs.get(another.data.id).status, "discarded");
});

test("queues independent generations and cancels only the selected job", async () => {
  const first = (await generate({ prompt: "First image", steps: 11 })).data.id;
  const second = (await generate({ prompt: "Second image", steps: 12 })).data.id;
  const third = (await generate({ prompt: "Third image", steps: 13 })).data.id;
  assert.equal(mock.jobs.get(first).graph["6"].inputs.text, "First image");
  assert.equal(mock.jobs.get(second).graph["2"].inputs.steps, 12);
  assert.equal(mock.jobs.get(third).graph["2"].inputs.steps, 13);
  assert.equal((await call(`/api/jobs/${first}`)).data.status, "running");
  assert.deepEqual((await call(`/api/jobs/${second}`)).data, { status: "queued", position: 1 });
  assert.deepEqual((await call(`/api/jobs/${third}`)).data, { status: "queued", position: 2 });

  await call("/api/cancel", { id: second });
  assert.equal(mock.jobs.has(second), false);
  assert.equal(mock.jobs.get(first).status, "running");
  assert.deepEqual((await call(`/api/jobs/${third}`)).data, { status: "queued", position: 1 });
  await call("/api/cancel", { id: "unrelated-job" });
  assert.equal(mock.jobs.get(first).status, "running");

  mock.jobs.get(first).status = "approval";
  const approval = (await call(`/api/jobs/${first}`)).data.approval;
  assert.equal((await call(`/api/jobs/${third}`)).data.status, "queued");
  await call("/api/cancel", { id: first });
  assert.equal(mock.jobs.get(first).status, "discarded");
  assert.equal(mock.jobs.get(third).status, "running");
  assert.equal((await call("/api/decision", { id: first, requestId: approval.request_id, decision: "accept" })).status, 409);
  await call("/api/cancel", { id: third });
  assert.equal(mock.jobs.get(third).status, "discarded");
});

test("generation timing starts after the queue and freezes before review, saving or interruption", async () => {
  const first = (await generate()).data.id, second = (await generate()).data.id;
  const running = (await call(`/api/jobs/${first}`)).data;
  assert.equal(running.generationStarted, mock.jobs.get(first).generationStarted);
  assert.equal(running.generationFinished, undefined);
  assert.deepEqual((await call(`/api/jobs/${second}`)).data, { status: "queued", position: 1 });

  const start = Date.now() - 65_432, finish = start + 65_432;
  mock.send({ type: "execution_start", data: { prompt_id: first, timestamp: start } });
  mock.send({ type: "executing", data: { prompt_id: first, node: "47", timestamp: finish } });
  Object.assign(mock.jobs.get(first), { status: "approval", generationFinished: finish });
  const review = (await call(`/api/jobs/${first}`)).data;
  assert.equal(review.status, "approval");
  assert.equal(review.generationStarted, start);
  assert.equal(review.generationFinished, finish);
  mock.send({ type: "executing", data: { prompt_id: first, node: "69", timestamp: finish + 600_000 } });
  mock.send({ type: "execution_success", data: { prompt_id: first, timestamp: finish + 900_000 } });
  await call("/api/decision", { id: first, requestId: review.approval.request_id, decision: "accept" });
  const saved = (await call(`/api/jobs/${first}`)).data;
  assert.equal(saved.status, "saved");
  assert.equal(saved.generationStarted, start);
  assert.equal(saved.generationFinished, finish);

  const next = (await call(`/api/jobs/${second}`)).data;
  assert.equal(next.generationStarted, mock.jobs.get(second).generationStarted);
  mock.send({ type: "execution_interrupted", data: { prompt_id: second, timestamp: next.generationStarted + 1250 } });
  await call("/api/cancel", { id: second });
  const canceled = (await call(`/api/jobs/${second}`)).data;
  assert.equal(canceled.status, "discarded");
  assert.equal(canceled.generationFinished - canceled.generationStarted, 1250);
});

test("propaga validación de ComfyUI y bloquea acceso externo y referencias de archivos", async () => {
  mock.setRejectPrompt(true);
  const failed = await generate();
  mock.setRejectPrompt(false);
  assert.equal(failed.status, 502);
  assert.match(failed.data.error, /Invalid sampler/);
  const forbidden = await call("/api/generate", {}, { Origin: "https://other.example" });
  assert.equal(forbidden.status, 403);
  for (const query of ["filename=..%2Fsecret.png", "filename=secret.png&subfolder=../private", "filename=secret.png&type=input"]) {
    assert.equal((await call(`/api/image?${query}`)).status, 400);
  }
  assert.throws(() => createApp({ comfyUrl: "http://external.example" }), /local HTTP/);
});

test("a loose Qwen finetune unlocks editing and leaves the recommended download selectable", async (t) => {
  const { model, textEncoder, vae } = QWEN_EDIT_DEFAULTS;
  const inventory = CATALOG.inventory;
  const originals = [CATALOG.models, CATALOG.textEncoders, CATALOG.vaes];
  t.after(() => {
    CATALOG.inventory = inventory;
    [CATALOG.models, CATALOG.textEncoders, CATALOG.vaes] = originals;
  });
  CATALOG.models = CATALOG.models.filter((name) => name !== model);
  CATALOG.textEncoders = CATALOG.textEncoders.filter((name) => name !== textEncoder);
  CATALOG.vaes = CATALOG.vaes.filter((name) => name !== vae);
  CATALOG.inventory = {
    root: ["Portrait.safetensors", "Other.safetensors", textEncoder, vae],
    families: { "@root/portrait.safetensors": "qwen-image-2.1", "@root/other.safetensors": "klein" },
  };
  const { data: setup } = await call("/api/setup/image-models?stage=edit");
  const files = setup.packs.find((pack) => pack.id === "qwen-image-2.1").files;
  assert.deepEqual(files.map((file) => file.installed), [false, true, true]);
  assert.equal(files[0].location, "@root/Portrait.safetensors");
  const { data } = await call("/api/bootstrap?panel=qwen");
  assert.equal(data.modelSetup, null);
  assert.deepEqual(data.catalog.models, [files[0].location]);
  const upload = await fetch(origin + "/api/post-upload?kind=image&panel=edit", {
    method: "POST", headers: { "Content-Type": "image/png" }, body: makePng(64, 64),
  });
  const edit = await call("/api/generate", { ...data.defaults, panel: "qwen", prompt: "Change sky", source: (await upload.json()).name });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  const job = mock.jobs.get(edit.data.id);
  assert.equal(job.graph["19:1"].class_type, "ArcshiftRootUNETLoader");
  assert.equal(job.graph["19:1"].inputs.unet_name, "Portrait.safetensors");
  assert.equal(job.graph["19:13"].class_type, "ArcshiftRootCLIPLoader");
  assert.equal(job.graph["19:4"].class_type, "ArcshiftRootVAELoader");
  job.status = "saved";
  mock.startNext();
});

test("Qwen Image Edit bootstraps, submits ordered references and compares the source", async () => {
  const { data: bootstrap } = await call("/api/bootstrap?panel=qwen");
  assert.equal(bootstrap.connectionError, null);
  assert.equal(bootstrap.modelSetup, null);
  assert.deepEqual(bootstrap.catalog.models, [QWEN_EDIT_DEFAULTS.model]);
  assert.equal(bootstrap.defaults.processingMP, 1);
  assert.ok(bootstrap.catalog.samplers.includes("heun"));
  assert.ok(bootstrap.catalog.schedulers.includes("normal"));
  assert.ok(bootstrap.catalog.loras.length);
  assert.ok(bootstrap.presets.length);
  const upload = async (width, height) => {
    const response = await fetch(origin + "/api/post-upload?kind=image&panel=edit", {
      method: "POST", headers: { "Content-Type": "image/png" }, body: makePng(width, height),
    });
    assert.equal(response.status, 200);
    return (await response.json()).name;
  };
  const [source, first, second] = await Promise.all([upload(641, 481), upload(256, 256), upload(256, 384)]);
  mock.setNodeError("Flux2Scheduler", 500);
  try {
    const selection = await call("/api/mask", { panel: "qwen", source: second, target: "jacket", model: EDIT_DEFAULTS.maskModel });
    assert.equal(selection.status, 200, JSON.stringify(selection.data));
    mock.jobs.get(selection.data.id).status = "saved";
    mock.startNext();
  } finally {
    mock.setNodeError("Flux2Scheduler", null);
  }
  const settings = {
    ...bootstrap.defaults, panel: "qwen", source, references: [first, second],
    prompt: "Use <image2> and <image3> to edit <image1>.", negative: "blur",
    sampler: "heun", scheduler: "normal", cfg: 2,
  };
  const edit = await call("/api/generate", settings);
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  assert.equal(edit.data.workspaceId, "qwen-edit");
  const job = mock.jobs.get(edit.data.id);
  assert.equal(job.graph.source.inputs.image, source);
  const conditioning = job.graph.qwen_conditioning.inputs;
  assert.equal(conditioning.negative_prompt, "blur");
  assert.equal(job.graph["2"].inputs.sampler_name, "heun");
  assert.equal(job.graph["2"].inputs.scheduler, "normal");
  assert.equal(job.graph["2"].inputs.cfg, 2);
  assert.equal(job.graph[conditioning["images.image_2"][0]].inputs.image, first);
  assert.equal(job.graph[conditioning["images.image_3"][0]].inputs.image, second);
  assert.equal(job.extra.framefield_saved_image.workspaceId, "qwen-edit");
  job.status = "approval";
  const { data: review } = await call(`/api/jobs/${edit.data.id}`);
  assert.equal(review.sourceImage, `/api/image?filename=${source}&subfolder=&type=input`);
  assert.equal((await call("/api/decision", { id: edit.data.id, requestId: review.approval.request_id, decision: "accept" })).status, 200);
  assert.equal((await call("/api/generate", { ...settings, references: Array(10).fill(first) })).status, 400);
});

test("edit uploads, optional reference, SAM selection and masked approval share the native queue", async () => {
  const bootstrap = (await call("/api/bootstrap?panel=edit")).data;
  assert.deepEqual(bootstrap.catalog.models, [officialKlein, alternateKlein]);
  assert.deepEqual(bootstrap.catalog.loras, CATALOG.loras);
  const upload = async (image) => {
    const response = await fetch(origin + "/api/upload", { method: "POST", headers: { "Content-Type": "image/png" }, body: image });
    assert.equal(response.status, 200); return response.json();
  };
  const bytes = makePng(640, 960), source = await upload(bytes), reference = await upload(makePng(512, 512));
  assert.equal((await upload(bytes)).name, source.name);
  assert.deepEqual(mock.uploads.get(source.name), bytes);
  const input = await fetch(origin + `/api/input?filename=${source.name}`);
  assert.equal(input.status, 200); assert.deepEqual(Buffer.from(await input.arrayBuffer()), bytes);
  const select = await call("/api/mask", { source: source.name, target: "jacket", model: EDIT_DEFAULTS.maskModel });
  assert.equal(select.status, 200);
  mock.jobs.get(select.data.id).status = "saved"; mock.startNext();
  const ready = (await call(`/api/jobs/${select.data.id}`)).data;
  assert.equal(ready.status, "mask-ready");
  assert.equal(ready.sourceImage, undefined);
  const maskImage = await fetch(origin + ready.images[0].url);
  const mask = await upload(Buffer.from(await maskImage.arrayBuffer()));
  const values = { ...structuredClone(EDIT_DEFAULTS), model: officialKlein, loras: [], panel: "edit", prompt: "Copy the jacket from image 2", source: source.name, reference: reference.name, maskEnabled: true, mask: mask.name, region: { x: 128, y: 192, width: 384, height: 576 } };
  const edit = await call("/api/generate", values);
  assert.equal(edit.status, 200);
  const job = mock.jobs.get(edit.data.id);
  assert.equal(job.graph["19:1"].inputs.unet_name, officialKlein);
  assert.equal(job.graph.reference.inputs.image, reference.name);
  assert.equal(job.graph.composite.inputs.x, 128);
  assert.equal(job.graph["19:10"].class_type, "SetLatentNoiseMask");
  job.status = "approval";
  const review = (await call(`/api/jobs/${edit.data.id}`)).data;
  assert.equal(review.status, "approval");
  const sourceUrl = `/api/image?filename=${source.name}&subfolder=&type=input`;
  assert.equal(review.sourceImage, sourceUrl);
  const compareSource = await fetch(origin + sourceUrl);
  assert.equal(compareSource.status, 200);
  assert.deepEqual(Buffer.from(await compareSource.arrayBuffer()), bytes);
  assert.equal((await call(`/api/image?filename=${source.name}&subfolder=private&type=input`)).status, 400);
  assert.equal((await call("/api/decision", { id: edit.data.id, requestId: review.approval.request_id, decision: "accept" })).status, 200);
  const saved = (await call(`/api/jobs/${edit.data.id}`)).data;
  assert.equal(saved.status, "saved");
  assert.equal(saved.sourceImage, sourceUrl);
  assert.equal((await call("/api/generate", { ...values, source: "../secret.png" })).status, 400);
  assert.equal((await fetch(origin + "/api/input?filename=../secret.png")).status, 400);
  assert.equal((await fetch(origin + "/api/upload", { method: "POST", headers: { "Content-Type": "image/png", Origin: "https://other.example" }, body: bytes })).status, 403);
  assert.equal((await fetch(origin + "/api/upload", { method: "POST", headers: { "Content-Type": "image/png" }, body: "not an image" })).status, 400);

  assert.ok(mock.calls.filter((item) => item.path === "/upload/image").every((item) => item.upload.type === "input" && !item.upload.subfolder));
  const submitted = mock.calls.filter((item) => item.path === "/prompt").length;
  mock.uploads.delete(source.name);
  const missing = await call("/api/generate", values);
  assert.equal(missing.status, 404);
  assert.equal(mock.calls.filter((item) => item.path === "/prompt").length, submitted);
  const lookup = mock.calls.findLast((item) => item.path === "/view");
  assert.equal(lookup.query.type, "input");
  assert.equal(lookup.query.filename, source.name);
  assert.equal((await upload(bytes)).name, source.name);
  assert.equal((await call("/api/generate", values)).status, 200);
});
