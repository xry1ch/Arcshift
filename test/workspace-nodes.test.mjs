import assert from "node:assert/strict";
import { once } from "node:events";
import { win32 } from "node:path";
import { test } from "node:test";
import { createApp } from "../server.mjs";
import { GENERATION_PACKS } from "../onboarding-model-sources.mjs";
import { createMockComfy } from "./mock-comfy.mjs";

const conditioning = "comfyui-krea2-conditioning";
const directory = "C:\\FramefieldFixture\\Portable";
const guiScript = win32.join(directory, "ComfyUI", "main.py");

async function fixture(t, { preview = false, pruna } = {}) {
  const mock = createMockComfy({ systemArgs: [guiScript], pruna });
  mock.missingNodes.add("ConditioningKrea2Rebalance");
  mock.missingNodes.add("MiniMaxH3RefModInspect");
  await once(mock.server.listen(0, "127.0.0.1"), "listening");
  const calls = [];
  let installation = directory;
  const app = createApp({
    comfyUrl: "http://127.0.0.1:" + mock.server.address().port,
    onboardingPreview: preview,
    setup: { installation: async () => installation },
    resolveStoragePaths: async () => ({ directory }),
    nodePackageInstaller: async (target, ids) => {
      calls.push({ target, ids });
      return ids.map((id) => ({ id, status: "installed" }));
    },
  });
  await once(app.listen(0, "127.0.0.1"), "listening");
  t.after(() => {
    app.close();
    app.closeAllConnections();
    for (const socket of mock.sockets) socket.destroy();
    mock.server.close();
    mock.server.closeAllConnections();
  });
  const origin = "http://127.0.0.1:" + app.address().port;
  const get = async (path) => {
    const response = await fetch(origin + path);
    assert.ok(response.ok, "GET " + path);
    return response.json();
  };
  const post = (path, data) => fetch(origin + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const install = (ids) => post("/api/setup/nodes", { ids });
  const restart = () => post("/api/restart", { idleOnly: true });
  return { mock, calls, get, post, install, restart, useUnrelatedInstallation() { installation = "C:\\FramefieldFixture\\AnotherPortable"; } };
}

test("missing required nodes gate their workspace until ComfyUI loads them", async (t) => {
  const { get, install, calls, mock } = await fixture(t);
  const dependency = (packs) => packs.find(({ id }) => id === conditioning);
  const krea = await get("/api/bootstrap?panel=generation");
  assert.equal(dependency(krea.modelSetup.nodePacks).installed, false);
  assert.equal(dependency(krea.modelSetup.nodePacks).installable, true);
  assert.equal((await get("/api/bootstrap?panel=edit")).modelSetup?.nodePacks, undefined);
  const h3 = await get("/api/bootstrap?panel=pruna");
  assert.equal(h3.nodeDependencies.find(({ feature }) => feature === "RefMod").required, false);
  assert.equal(h3.modelSetup?.nodePacks, undefined);

  const invalid = await install(["https://example.test/node.zip"]);
  assert.equal(invalid.status, 400);
  const response = await install([conditioning, "rgthree-comfy"]);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).restartRequired, true);
  assert.deepEqual(calls, [{ target: { directory }, ids: [conditioning] }]);
  const staged = dependency((await get("/api/bootstrap")).modelSetup.nodePacks);
  assert.equal(staged.restartRequired, true);
  assert.equal(staged.installable, false);

  mock.missingNodes.delete("ConditioningKrea2Rebalance");
  const refreshed = await get("/api/bootstrap");
  assert.equal(refreshed.modelSetup?.nodePacks, undefined);
  assert.equal(dependency(refreshed.nodeDependencies).installed, true);
});

test("install refuses a different Portable and the onboarding preview simulates it", async (t) => {
  const normal = await fixture(t);
  normal.useUnrelatedInstallation();
  assert.equal((await normal.install([conditioning])).status, 409);
  assert.equal(normal.calls.length, 0);

  const preview = await fixture(t, { preview: true });
  const packs = () => preview.get("/api/setup/image-models").then(({ packs }) => packs[0].nodePacks);
  assert.equal((await packs()).find(({ id }) => id === conditioning).installed, false);
  assert.equal((await preview.install([conditioning])).status, 200);
  assert.equal((await packs()).find(({ id }) => id === conditioning).installed, true);
  assert.equal(preview.calls.length, 0);
});

test("a failed Krea node check stays on its card and cannot block selected H3 models", async (t) => {
  const h3 = GENERATION_PACKS.find(({ id }) => id === "h3-image");
  const filenames = (type) => h3.files.filter(({ folder }) => folder === type).map(({ filename }) => filename);
  const { get, post, mock } = await fixture(t, { preview: true, pruna: {
    models: filenames("diffusion_models"), textEncoders: filenames("text_encoders"), vaes: filenames("vae"), loras: filenames("loras"),
  } });
  const failedNode = "ConditioningKrea2Rebalance";
  mock.setNodeError(failedNode, 500);
  mock.setNodeError("MiniMaxH3RefModInspect", 500);
  const { packs } = await get("/api/setup/image-models");
  const kreaCheck = packs.find(({ id }) => id === "krea2").nodePacks.find(({ id }) => id === conditioning);
  assert.deepEqual(kreaCheck.failedChecks, [failedNode]);
  assert.deepEqual(kreaCheck.missing, []);
  assert.equal(kreaCheck.installed, false);
  assert.equal(kreaCheck.installable, false);
  assert.ok(packs.find(({ id }) => id === h3.id).nodePacks.filter(({ required }) => required).every(({ installed }) => installed));

  assert.equal((await (await post("/api/setup/hardware", {})).json()).stage, "models");
  const rejected = await post("/api/setup/finish", { files: ["krea2-text-encoder"] });
  assert.equal(rejected.status, 502);
  assert.match((await rejected.json()).error, /ConditioningKrea2Rebalance/);
  const start = mock.calls.length;
  const accepted = await post("/api/setup/finish", { files: h3.files.map(({ id }) => id) });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).stage, "edit");
  const probes = mock.calls.slice(start).map(({ path }) => path);
  assert.ok(probes.includes("/object_info/MiniMaxH3ImageConditioning"));
  assert.ok(!probes.includes(`/object_info/${failedNode}`));
  assert.ok(!probes.includes("/object_info/MiniMaxH3RefModInspect"));
});

test("video defaults to Low VRAM only when both KJNodes classes are available", async (t) => {
  const { get, mock } = await fixture(t);
  const video = () => get("/api/bootstrap?panel=video");
  assert.equal((await video()).defaults.lowVram, true);
  mock.missingNodes.add("MiniMaxChunkFeedForward");
  const incomplete = await video();
  assert.equal(incomplete.defaults.lowVram, false);
  const dependency = incomplete.nodeDependencies.find(({ id }) => id === "comfyui-kjnodes");
  assert.equal(dependency.required, false);
  assert.equal(dependency.installed, false);
  assert.deepEqual(dependency.missing, ["MiniMaxChunkFeedForward"]);
  mock.missingNodes.clear();
  assert.equal((await video()).defaults.lowVram, true);
});

test("node setup restart preserves a running or queued ComfyUI job", async (t) => {
  const { get, restart, mock } = await fixture(t);
  mock.jobs.set("existing", { status: "queued", graph: {} });
  const result = await restart();
  assert.equal(result.status, 409);
  assert.match((await result.json()).error, /queue to finish/);
  assert.equal(mock.jobs.get("existing").status, "queued");
  assert.equal((await get("/api/health")).app, "arcshift");
});
