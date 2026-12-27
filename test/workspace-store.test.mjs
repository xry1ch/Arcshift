import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { createApp } from "../server.mjs";
import { createWorkspaceStore } from "../workspace-store.mjs";

const settingsKey = "workflow-studio.krea2.settings";
const jobsKey = "workflow-studio.krea2.jobs";
const selectedKey = "workflow-studio.krea2.selectedJob";
const stateRoute = "/api/workspace/state";
const draftRoute = "/api/workspace/drafts/source";
const maskTaskRoute = "/api/workspace/drafts/maskTask";
const draft = Buffer.from("000000046e756c6c", "hex");

test("prompts and media can be forgotten independently, including embedded animation and mask text", async (t) => {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, "arcshift-privacy-"));
  t.after(async () => {
    assert.equal(dirname(await realpath(root)), parent);
    await rm(root, { recursive: true, force: true });
  });
  const settings = { rememberInputs: true };
  const store = createWorkspaceStore(root, async () => settings);
  const update = (changes) => store.updatePreferences(changes, () => Object.assign(settings, changes));
  const saved = { prompt: "private", gridImage: "gallery/photo.png", animationDraftId: "id", maskTarget: "private",
    modeDrafts: { swap: { prompt: "private", target: "private" } }, post: { audioDescription: "private", seed: 3 } };
  const bytes = Buffer.from([255, 0, 68, 0, 231]);
  const saveDraft = (key) => {
    const text = key === "mask" ? { key: "private" } : { animationDraft: { id: "id", prompt: "private" } };
    const data = JSON.stringify({ ...text, blob: { $framefieldBlob: 0 } });
    const header = Buffer.from(JSON.stringify({ data, blobs: [{ size: bytes.length, type: "image/png" }] }));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(header.length);
    const request = Readable.from([size, header, bytes]);
    request.headers = { "content-type": "application/octet-stream" };
    return store.saveDraft(key, request);
  };
  await store.update({ [settingsKey]: saved });
  await saveDraft("video-first-frame");
  await update({ rememberPrompts: false });
  await saveDraft("mask");
  await store.update({ [settingsKey]: saved });
  assert.deepEqual((await store.read())[settingsKey], { gridImage: "gallery/photo.png", animationDraftId: "id", post: { seed: 3 } });
  for (const key of ["video-first-frame", "mask"]) {
    const data = await readFile(join(root, "drafts", key + ".draft"));
    assert.ok(!data.includes("private"));
    assert.deepEqual(data.subarray(4 + data.readUInt32BE()), bytes);
  }
  await update({ rememberPrompts: true, rememberMedia: false });
  assert.equal((await store.read())[settingsKey].prompt, undefined);
  await store.update({ [settingsKey]: saved });
  const { gridImage, animationDraftId, ...textOnly } = saved;
  assert.deepEqual((await store.read())[settingsKey], textOnly);
  await saveDraft("video-first-frame");
  await update({ rememberMedia: true });
  await assert.rejects(store.openDraft("video-first-frame"), { status: 404 });
  await assert.rejects(store.openDraft("mask"), { status: 404 });
});

test("the timeline shares approved ancestors and keeps continuation states server-side", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "arcshift-timeline-"));
  t.after(async () => {
    await rm(join(root, "workspace.json"), { force: true });
    await rmdir(root);
  });
  const clips = "workflow-studio.video.clips";
  const store = createWorkspaceStore(root, async () => ({ rememberInputs: false }));
  const start = { checkpoint: "original" };
  await store.archiveClip({ id: "one", source: start });
  const a = { checkpoint: "a", previous: "original" }, b = { checkpoint: "b", previous: "original" };
  await Promise.all([store.archiveClip({ id: "two", source: a }), store.archiveClip({ id: "three", source: b })]);
  const reopened = createWorkspaceStore(root, async () => ({ rememberInputs: false }));
  assert.deepEqual(await reopened.videoSequence("two"), [start, a]);
  assert.deepEqual(await reopened.videoSequence("three"), [start, b]);
  assert.deepEqual(await reopened.videoSource("one"), start);
  assert.deepEqual((await reopened.read())[clips], [
    { id: "one", parent: null }, { id: "two", parent: "one" }, { id: "three", parent: "one" },
  ]);
  assert.throws(() => reopened.update({ [clips]: [] }), /Invalid workspace/);
  await assert.rejects(reopened.videoSequence("one"), /two approved/);
});

test("workspace settings and draft inputs live in User and honor Remember inputs and shutdown", async () => {
  const directory = await mkdtemp(join(tmpdir(), "framefield-workspace-test-"));
  const file = join(directory, "workspace.json");
  let app;
  let origin;
  let canStop = false;
  async function start() {
    app = createApp({
      workspaceDirectory: directory,
      setupProgressFile: join(directory, "onboarding.json"),
      stopComfyUI: async () => {
        if (!canStop) throw new Error("Could not stop the test service.");
        return { stopped: true };
      },
    });
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    origin = `http://127.0.0.1:${app.address().port}`;
  }
  async function close() {
    if (!app?.listening) return;
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
  }
  const get = (path) => fetch(origin + path);
  const post = (path, body) => fetch(origin + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const putDraft = (path) => fetch(origin + path, {
    method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: draft,
  });

  try {
    await start();
    assert.deepEqual(await (await get(stateRoute)).json(), {});
    const settings = { prompt: "Keep on disk", loras: [{ name: "test.safetensors", enabled: true, strength: 1 }] };
    const [setSettings, setJobs] = await Promise.all([
      post(stateRoute, { values: { [settingsKey]: settings } }),
      post(stateRoute, { values: { [jobsKey]: [{ id: "test-job" }], [selectedKey]: "test-job" } }),
    ]);
    assert.deepEqual([setSettings.status, setJobs.status], [200, 200]);
    assert.equal((await post(stateRoute, { values: { unrelated: true } })).status, 400);
    assert.equal((await putDraft("/api/workspace/drafts/unknown")).status, 404);
    assert.equal((await putDraft(draftRoute)).status, 204);

    await close();
    await start();
    let saved = await (await get(stateRoute)).json();
    assert.deepEqual(saved[settingsKey], settings);
    assert.deepEqual(saved[jobsKey], [{ id: "test-job" }]);
    assert.deepEqual(Buffer.from(await (await get(draftRoute)).arrayBuffer()), draft);

    const privateJob = { id: "test-job", panel: "generation", state: { status: "approval" } };
    const job = { ...privateJob, label: "Draft prompt in the queue" };
    const approvalJob = {
      ...job, sourceImage: "/api/image?filename=private.png",
      state: { ...job.state, approval: { animationPrompt: "Full prompt for Animate", images: [{ filename: "private.png" }] } },
    };
    const [addJob, updateJob] = await Promise.all([
      post(stateRoute, { jobs: { add: [{ id: "another-job" }] } }),
      post(stateRoute, { jobs: { update: [approvalJob] } }),
    ]);
    assert.deepEqual([addJob.status, updateJob.status], [200, 200]);
    assert.deepEqual((await (await get(stateRoute)).json())[jobsKey], [job, { id: "another-job" }]);
    assert.equal((await post(stateRoute, { jobs: { remove: ["another-job"] } })).status, 200);
    assert.equal((await post(stateRoute, { jobs: { update: [{ id: "another-job" }] } })).status, 200);
    assert.equal((await post(stateRoute, { jobs: { remove: [42] } })).status, 400);
    assert.deepEqual((await (await get(stateRoute)).json())[jobsKey], [job]);

    const failure = "Private error details ".repeat(100);
    const failedJob = { ...job, state: { status: "failed", error: failure } };
    assert.equal((await post(stateRoute, { jobs: { update: [failedJob] } })).status, 200);
    assert.equal((await (await get(stateRoute)).json())[jobsKey][0].state.error, failure.slice(0, 1000));
    const lastPromptKey = "workflow-studio.krea2.lastEnhancedPrompt";
    assert.equal((await post(stateRoute, { values: { [lastPromptKey]: "Private enhanced prompt" } })).status, 200);
    assert.equal((await (await get(stateRoute)).json())[lastPromptKey], "Private enhanced prompt");
    assert.equal((await post("/api/settings", { rememberInputs: false })).status, 200);
    saved = JSON.parse(await readFile(file, "utf8"));
    assert.equal(saved[lastPromptKey], undefined);
    assert.deepEqual(saved[settingsKey], { loras: settings.loras });
    assert.deepEqual(saved[jobsKey], [{ ...privateJob, state: { status: "failed" } }]);
    const inputsRevisionKey = "workflow-studio.krea2.savedImageInputsRevision";
    const inputsRevision = saved[inputsRevisionKey];
    assert.match(inputsRevision, /^[a-f0-9-]{36}$/);
    const workspace = await (await get(stateRoute)).json();
    assert.deepEqual(workspace[jobsKey], [{ ...privateJob, state: { status: "failed" } }]);
    assert.equal(workspace[inputsRevisionKey], undefined);
    assert.equal((await post(stateRoute, { values: { [inputsRevisionKey]: null } })).status, 400);
    assert.equal((await post(stateRoute, { jobs: { update: [approvalJob] } })).status, 200);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8"))[jobsKey], [privateJob]);
    assert.equal((await get(draftRoute)).status, 404);
    assert.equal((await putDraft(draftRoute)).status, 204);
    assert.equal((await post(stateRoute, { values: { [settingsKey]: settings } })).status, 200);
    assert.equal((await post("/api/settings", { rememberInputs: true })).status, 200);
    assert.equal((await get(draftRoute)).status, 404);
    assert.deepEqual((await (await get(stateRoute)).json())[settingsKey], { loras: settings.loras });

    assert.equal((await putDraft(maskTaskRoute)).status, 204);
    assert.equal((await post("/api/shutdown", {})).status, 500);
    assert.equal((await get(maskTaskRoute)).status, 200);
    assert.deepEqual((await (await get(stateRoute)).json())[jobsKey], [privateJob]);

    canStop = true;
    assert.equal((await post("/api/shutdown", {})).status, 200);
    saved = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(saved, { [settingsKey]: { loras: settings.loras }, [inputsRevisionKey]: inputsRevision });
    assert.equal((await get(maskTaskRoute)).status, 404);
  } finally {
    await close();
    for (const path of [file, join(directory, "onboarding.json"), join(directory, "drafts", "source.draft"), join(directory, "drafts", "maskTask.draft")]) {
      await rm(path, { force: true });
    }
    await rmdir(join(directory, "drafts")).catch((error) => { if (error.code !== "ENOENT") throw error; });
    await rmdir(directory);
  }
});
