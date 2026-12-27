import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { I2I_DEFAULTS } from "../i2i.mjs";
import { captureSavedImage, savedImageEntry } from "../saved-images.mjs";
import { createApp } from "../server.mjs";
import { DEFAULTS } from "../workflow.mjs";
import { createWorkspaceStore } from "../workspace-store.mjs";
import { createMockComfy } from "./mock-comfy.mjs";

const jobsKey = "workflow-studio.krea2.jobs";
const output = { filename: "approved.png", type: "output", subfolder: "" };

async function tempProfile(t, prefix) {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, prefix));
  t.after(async () => {
    const target = await realpath(directory);
    assert.equal(dirname(target), parent);
    await rm(target, { recursive: true, force: true });
  });
  return directory;
}

test("recent saves are bounded, deduplicated and independent of active jobs", async (t) => {
  const directory = await tempProfile(t, "framefield-recent-");
  let rememberInputs = true;
  const store = createWorkspaceStore(directory, async () => ({ rememberInputs }));
  const submitted = { ...I2I_DEFAULTS, prompt: "input prompt", randomSeed: true,
    character: { ...I2I_DEFAULTS.character, api_token: "unused-test-token", character_info: "input details" } };
  const capture = captureSavedImage("i2i", I2I_DEFAULTS, submitted, { prompt: {} }, { seed: 872503 }, true);
  assert.equal(capture.settings.randomSeed, false);
  assert.equal(capture.settings.seed, 872503);
  assert.ok(!Object.hasOwn(capture.settings.character, "api_token"));
  const { revision: inputsRevision } = await store.savedImageInputPolicy();
  const save = (number) => ({ ...capture, inputsRevision, id: "image-" + number, image: output, imageCount: 1, savedAt: number });
  for (let number = 1; number <= 9; number++) await store.archiveImage(save(number));
  await store.update({}, { add: [{ id: "image-10" }, { id: "still-active" }] });
  await Promise.all([store.archiveImage(save(10)), store.archiveImage(save(10)), store.update({}, { add: [{ id: "image-10" }] })]);
  assert.deepEqual((await store.read())[jobsKey], [{ id: "still-active" }]);
  assert.deepEqual((await store.savedImages()).map(({ id }) => id), Array.from({ length: 8 }, (_, index) => "image-" + (10 - index)));
  await store.clearJobs();

  const reopened = createWorkspaceStore(directory, async () => ({ rememberInputs }));
  assert.equal((await reopened.savedImages())[0].settings.prompt, "input prompt");
  await reopened.updatePreferences({ rememberPrompts: false, rememberMedia: false }, async () => { rememberInputs = false; });
  rememberInputs = true;
  const [last] = await reopened.savedImages();
  assert.ok(!Object.hasOwn(last.settings, "prompt"));
  assert.ok(!Object.hasOwn(last.settings.character, "character_info"));
  assert.equal(last.seed, 872503);
  assert.equal((await reopened.savedImages()).length, 8);
});

test("the selected history limit trims older entries immediately without touching jobs or files", async (t) => {
  const directory = await tempProfile(t, "arcshift-history-limit-");
  await writeFile(join(directory, output.filename), "output");
  const preferences = { recentSavesLimit: 16 };
  const store = createWorkspaceStore(directory, async () => preferences);
  const changeLimit = (recentSavesLimit) => store.updatePreferences({ recentSavesLimit },
    () => { preferences.recentSavesLimit = recentSavesLimit; });
  await store.update({}, { add: [{ id: "running" }] });
  for (let i = 1; i <= 17; i++) {
    await store.archiveImage({ id: String(i), savedAt: i, image: output, settings: { seed: i } });
  }
  assert.equal((await store.savedImages()).length, 16);
  await changeLimit(4);
  assert.deepEqual((await store.savedImages()).map((entry) => entry.id), ["17", "16", "15", "14"]);
  assert.deepEqual((await store.read())[jobsKey], [{ id: "running" }]);
  await changeLimit(32);
  assert.equal((await store.savedImages()).length, 4);
  assert.equal(await readFile(join(directory, output.filename), "utf8"), "output");
});

test("clearing recent video saves leaves active jobs and later results in place", async (t) => {
  const directory = await tempProfile(t, "arcshift-videos-");
  const store = createWorkspaceStore(directory, async () => ({}));
  await store.update({}, { add: [{ id: "running" }] });
  for (const panel of ["video", "post"]) {
    const entry = savedImageEntry(panel, { panel, settings: {}, workspaceId: panel }, {
      images: [{ filename: "approved.mp4", subfolder: "", type: "output" }],
    });
    assert.equal(entry.image.media_type, "video");
    await store.archiveImage(entry);
  }
  await store.clearSavedImages(["video"]);
  assert.deepEqual((await store.savedImages()).map(({ id }) => id), ["post"]);
  assert.deepEqual((await store.read())[jobsKey], [{ id: "running" }]);
});

test("Arcshift archives a confirmed automatic save without a browser checking the job", async (t) => {
  const directory = await tempProfile(t, "framefield-save-event-");
  const mock = createMockComfy();
  await once(mock.server.listen(0, "127.0.0.1"), "listening");
  const studio = createApp({
    comfyUrl: "http://127.0.0.1:" + mock.server.address().port,
    workspaceDirectory: directory,
    setupProgressFile: join(directory, "onboarding.json"),
  });
  await once(studio.listen(0, "127.0.0.1"), "listening");
  t.after(() => {
    for (const socket of mock.sockets) socket.destroy();
    for (const server of [studio, mock.server]) { server.close(); server.closeAllConnections(); }
  });
  const origin = "http://127.0.0.1:" + studio.address().port;
  const send = (path, data) => fetch(origin + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const history = () => fetch(origin + "/api/saved-images").then((response) => response.json());
  assert.equal((await send("/api/settings", { saveOutputMetadata: false, simplifyQueue: true })).status, 200);
  const prompt = "Generate a blue ceramic bowl";
  const request = await send("/api/generate", { ...DEFAULTS, prompt, steps: 13, randomSeed: true, autoApprove: true });
  assert.equal(request.status, 200);
  const queued = await request.json();
  const job = mock.jobs.get(queued.id);
  assert.equal(job.graph["69"].class_type, "ArcshiftSaveImageWithoutMetadata");
  assert.deepEqual(await history(), []);
  job.status = "approval";
  const deadline = Date.now() + 5000;
  while (job.status !== "saved") {
    assert.ok(Date.now() < deadline, "automatic approval finishes");
    await delay(25);
  }
  mock.send({ type: "executed", data: { node: "69", prompt_id: queued.id, output: { images: [output] } } });
  let entries = await history();
  while (!entries.length) {
    assert.ok(Date.now() < deadline, "the completion event is archived");
    await delay(25);
    entries = await history();
  }
  assert.equal(entries.length, 1);
  assert.equal(entries[0].seed, queued.seed);
  assert.equal(entries[0].settings.seed, queued.seed);
  assert.equal(entries[0].settings.randomSeed, false);
  assert.equal(entries[0].settings.prompt, prompt);
  assert.equal(entries[0].settings.steps, 13);
  assert.equal(entries[0].workspaceId, "generation");
  assert.deepEqual(entries[0].image, output);
  assert.ok(!mock.calls.some(({ path }) => path.startsWith("/history/")));
});

test("an accepted generation is recoverable when the browser reloads during submission", { timeout: 10_000 }, async (t) => {
  const directory = await tempProfile(t, "framefield-queue-reload-");
  const mock = createMockComfy();
  const accepted = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const reopening = Promise.withResolvers();
  mock.server.prependListener("request", (request, response) => {
    if (request.method !== "POST" || request.url !== "/prompt") return;
    const end = response.end.bind(response);
    response.end = (...args) => {
      accepted.resolve();
      void reply.promise.then(() => end(...args));
      return response;
    };
  });
  await once(mock.server.listen(0, "127.0.0.1"), "listening");
  const studio = createApp({
    comfyUrl: "http://127.0.0.1:" + mock.server.address().port,
    workspaceDirectory: directory,
    setupProgressFile: join(directory, "onboarding.json"),
  });
  studio.prependListener("request", (request) => {
    if (request.url === "/api/workspace/state") reopening.resolve();
  });
  await once(studio.listen(0, "127.0.0.1"), "listening");
  t.after(() => {
    reply.resolve();
    for (const socket of mock.sockets) socket.destroy();
    for (const server of [studio, mock.server]) { server.close(); server.closeAllConnections(); }
  });
  const origin = "http://127.0.0.1:" + studio.address().port;
  const send = (path, data, signal) => fetch(origin + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data), signal });
  assert.equal((await send("/api/settings", { rememberInputs: false })).status, 200);
  const browser = new AbortController();
  const prompt = "Generate an emerald ceramic bowl";
  const original = send("/api/generate", { ...DEFAULTS, prompt, queueLabel: prompt }, browser.signal)
    .then(({ status }) => status, ({ name }) => name);
  await Promise.race([accepted.promise, original.then((outcome) => assert.fail(`Generation replied before ComfyUI accepted it: ${outcome}`))]);
  browser.abort();
  assert.equal(await original, "AbortError");
  const reloaded = fetch(origin + "/api/workspace/state");
  await reopening.promise;
  reply.resolve();
  const response = await reloaded;
  assert.equal(response.status, 200);
  const jobs = (await response.json())[jobsKey];
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  assert.ok(mock.jobs.has(job.id));
  assert.equal(job.panel, "generation");
  assert.equal(job.workspaceId, "generation");
  assert.deepEqual(job.state, { status: "queued" });
  assert.ok(!JSON.stringify(job).includes(prompt));
  const resumed = await fetch(origin + "/api/jobs/" + job.id);
  assert.equal((await resumed.json()).status, "running");
});

test("forgotten prompts stay out of recent saves after remembering again and restarting Arcshift", async (t) => {
  const directory = await tempProfile(t, "arcshift-forgotten-prompt-");
  const mock = createMockComfy();
  await once(mock.server.listen(0, "127.0.0.1"), "listening");
  let studio;
  let origin;
  async function startStudio() {
    studio = createApp({
      comfyUrl: "http://127.0.0.1:" + mock.server.address().port,
      workspaceDirectory: directory,
      setupProgressFile: join(directory, "onboarding.json"),
    });
    await once(studio.listen(0, "127.0.0.1"), "listening");
    origin = "http://127.0.0.1:" + studio.address().port;
  }
  async function stopStudio() {
    const closed = once(studio, "close");
    studio.close();
    studio.closeAllConnections();
    await closed;
    await Promise.all([...mock.sockets].map((socket) => {
      const disconnected = once(socket, "close");
      socket.destroy();
      return disconnected;
    }));
  }
  t.after(() => {
    studio?.close();
    studio?.closeAllConnections();
    for (const socket of mock.sockets) socket.destroy();
    mock.server.close();
    mock.server.closeAllConnections();
  });
  const send = (path, data) => fetch(origin + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  async function queue(prompt, seed) {
    const response = await send("/api/generate", { ...DEFAULTS, prompt, seed, randomSeed: false, steps: 13 });
    assert.equal(response.status, 200);
    return response.json();
  }
  async function approve({ id }) {
    const job = mock.jobs.get(id);
    job.status = "approval";
    const response = await send("/api/decision", { id, requestId: job.approvalId, decision: "accept" });
    assert.equal(response.status, 200);
    const status = await fetch(origin + "/api/jobs/" + id).then((response) => response.json());
    assert.equal(status.status, "saved");
    const entries = await fetch(origin + "/api/saved-images").then((response) => response.json());
    const entry = entries.find((entry) => entry.id === id);
    assert.ok(entry, "the image was still added to recent saves");
    return entry;
  }

  await startStudio();
  const oldPrompt = "An old prompt to forget";
  const forgotten = await queue(oldPrompt, 101);
  assert.equal(mock.jobs.get(forgotten.id).extra.framefield_saved_image.settings.prompt, oldPrompt);
  assert.equal((await send("/api/settings", { rememberInputs: false })).status, 200);
  assert.equal((await send("/api/settings", { rememberInputs: true })).status, 200);
  const newPrompt = "A new prompt to remember";
  const current = await queue(newPrompt, 102);
  const legacy = await queue("An old capture without a privacy revision", 103);
  delete mock.jobs.get(legacy.id).extra.framefield_saved_image.inputsRevision;

  await stopStudio();
  await startStudio();
  const first = await approve(forgotten);
  assert.ok(!Object.hasOwn(first.settings, "prompt"));
  assert.equal(first.settings.seed, 101);
  assert.equal(first.settings.steps, 13);
  assert.equal((await approve(current)).settings.prompt, newPrompt);
  const unversioned = await approve(legacy);
  assert.ok(!Object.hasOwn(unversioned.settings, "prompt"));
  assert.equal(unversioned.settings.seed, 103);
});
