import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createApp } from "../server.mjs";
import { createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const mock = createMockComfy();
mock.missingNodes.add("MiniMaxChunkFeedForward");
const fixture = await createImageLibraryFixture();
await once(mock.server.listen(0, "127.0.0.1"), "listening");
const app = createApp({
  comfyUrl: "http://127.0.0.1:" + mock.server.address().port,
  presetsFile: join(fixture.directory, "presets.json"),
  workspaceDirectory: join(fixture.directory, "workspace"),
  ...fixture.options,
});
await once(app.listen(0, "127.0.0.1"), "listening");
const origin = "http://127.0.0.1:" + app.address().port;
const conditioning = {
  id: "comfyui-krea2-conditioning", name: "Krea 2 Conditioning", version: "1.0.2",
  url: "https://github.com/huwhitememes/comfyui-krea2-conditioning", source: "external",
  required: true, installable: true, installed: false, missing: ["ConditioningKrea2Rebalance"],
};
const enhance = {
  ...conditioning, id: "yanc_lmstudio", name: "YANC LM Studio", feature: "Enhance",
  required: false, version: "1.2.0", missing: ["> LMStudio"],
};
const seedvr2 = {
  ...enhance, id: "seedvr2_videoupscaler", name: "SeedVR2", feature: "Upscale",
  missing: ["SeedVR2VideoUpscaler"],
};
const kjnodes = {
  ...enhance, id: "comfyui-kjnodes", name: "KJNodes", feature: "Low VRAM",
  missing: ["MiniMaxLowVRAMAttention", "MiniMaxChunkFeedForward"],
};
const model = {
  id: "krea-test-model", name: "Krea 2 test checkpoint", filename: "krea-test-model.safetensors",
  folder: "diffusion_models", bytes: 8192, installed: true,
};

let browser;
try {
  browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge", headless: true });
  const onboarding = await browser.newPage();
  const errors = [];
  onboarding.on("pageerror", (error) => errors.push(error.message));
  let downloaded = false, loaded = false, failed = false;
  await onboarding.route("**/api/setup", (route) => route.fulfill({ json: { connected: true, needsSetup: false, onboarding: "models" } }));
  await onboarding.route("**/api/setup/image-models?*", (route) => route.fulfill({ json: {
    packs: [{
      id: "krea2", name: "Krea 2", files: [model], goals: ["generation"], workspaces: ["generation"], missing: [],
      nodePacks: [failed ? { ...conditioning, installable: false, missing: [], failedChecks: ["ConditioningKrea2Rebalance"] }
        : { ...conditioning, installed: loaded, restartRequired: !loaded && downloaded }, enhance],
    }, ...(failed ? [{ id: "h3-image", name: "MiniMax H3 Image", goals: ["generation"], workspaces: ["h3-generation"], missing: [], nodePacks: [],
      files: [{ ...model, id: "h3-test-model", name: "H3 checkpoint" }] }] : [])],
    selected: { krea2: [model.id] }, nodeInstallAvailable: true, nodeRestartAvailable: true,
  } }));
  await onboarding.route("**/api/setup/finish", (route) => route.fulfill({ json: { stage: "loras" } }));
  await onboarding.route("**/api/setup/nodes", async (route) => {
    assert.deepEqual(route.request().postDataJSON().ids, [conditioning.id]);
    downloaded = true;
    await route.fulfill({ json: { restartRequired: true, results: [{ id: conditioning.id, status: "installed" }] } });
  });
  let restartRequests = 0;
  async function rejectBusyRestart(route) {
    assert.deepEqual(route.request().postDataJSON(), { idleOnly: true });
    restartRequests++;
    await route.fulfill({ status: 409, json: { error: "Wait for the ComfyUI queue to finish before restarting." } });
  }
  await onboarding.route("**/api/restart", rejectBusyRestart);
  await onboarding.goto(origin);
  await onboarding.click("#setup-goals-continue");
  const modelCard = onboarding.locator("#setup-model-packs .setup-model-pack");
  await modelCard.getByText("Krea 2 Conditioning", { exact: true }).waitFor();
  const next = onboarding.locator("#setup-models-continue");
  assert.equal(await next.isDisabled(), true);
  await modelCard.getByRole("switch", { name: "Install Krea 2" }).uncheck();
  await onboarding.locator("#setup-models-skip:enabled").waitFor();
  await modelCard.getByRole("switch", { name: "Install Krea 2" }).check();
  await onboarding.getByRole("button", { name: "Install nodes", exact: true }).click();
  await onboarding.locator("#setup-models-status").getByText(/Restart ComfyUI after jobs finish/).waitFor();
  assert.equal(await next.isDisabled(), true);
  await modelCard.locator(".setup-model-file-status").getByText("Restart needed", { exact: true }).waitFor();
  await onboarding.getByRole("button", { name: "Restart and check", exact: true }).click();
  await onboarding.locator("#setup-models-status").getByText(/Wait for the ComfyUI queue/).waitFor();
  loaded = true;
  await onboarding.getByRole("button", { name: "Check nodes", exact: true }).click();
  await onboarding.locator("#setup-models-continue:enabled").waitFor();
  await next.click();
  await onboarding.locator("#setup-extras").getByText("Enhance", { exact: true }).waitFor();
  await onboarding.route("**/api/enhance/models", (route) => route.fulfill({ json: { models: ["local-model"] } }));
  await onboarding.click("#setup-lm-check");
  await onboarding.locator("#setup-lm-status").getByText(/Connected · 1 model/).waitFor();
  await onboarding.click("#setup-optional-back");
  await onboarding.locator(".setup-node-section summary").click();

  failed = true;
  await onboarding.getByRole("button", { name: "Locate files" }).click();
  const kreaCard = modelCard.filter({ has: onboarding.getByRole("switch", { name: "Install Krea 2", exact: true }) });
  await kreaCard.getByText(/Node check failed/).waitFor();
  await kreaCard.getByText("Could not verify ConditioningKrea2Rebalance.", { exact: true }).waitFor();
  await modelCard.getByRole("switch", { name: "Install MiniMax H3 Image" }).check();
  assert.equal(await next.isDisabled(), true);
  await kreaCard.getByRole("switch").uncheck();
  await onboarding.locator("#setup-models-continue:enabled").waitFor();
  assert.equal(await kreaCard.getByText(/Node check failed/).isVisible(), true);
  assert.equal(await onboarding.getByRole("button", { name: "Check nodes", exact: true }).isVisible(), true);
  await onboarding.close();

  const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/setup/image-models?*", (route) => route.abort());
  await page.route("**/api/restart", rejectBusyRestart);
  let ready = false;
  await page.route("**/api/bootstrap?*", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const panel = new URL(route.request().url()).searchParams.get("panel");
    const required = { ...conditioning, installed: ready, restartRequired: !ready };
    data.nodeInstallAvailable = true;
    data.nodeRestartAvailable = true;
    data.nodeDependencies = panel === "post" ? [seedvr2] : panel === "video" ? [kjnodes, enhance] : [required, enhance];
    data.modelSetup = panel === "generation" && !ready ? { name: "Krea 2", nodePacks: [required] } : null;
    await route.fulfill({ response, json: data });
  });
  await page.goto(origin);
  const cover = page.locator("#workspace-model-cover");
  await cover.getByRole("heading", { name: "Finish workflow setup" }).waitFor();
  assert.equal(await page.locator("#generate").isDisabled(), true);
  await cover.getByRole("button", { name: "Set up workflow" }).click();
  const recovery = page.locator("#workspace-model-recovery");
  await recovery.getByRole("list", { name: "ComfyUI nodes" }).getByText("Krea 2 Conditioning", { exact: true }).waitFor();
  await recovery.getByRole("button", { name: "Restart and check", exact: true }).click();
  await recovery.locator("#model-recovery-status").getByText(/Wait for the ComfyUI queue/).waitFor();
  assert.equal(restartRequests, 2);
  ready = true;
  await recovery.getByRole("button", { name: "Check again" }).click();
  await recovery.waitFor({ state: "hidden" });
  await cover.waitFor({ state: "hidden" });
  await page.locator("#workspace-node-notice").getByText("Optional nodes for Enhance").waitFor();
  await page.getByRole("link", { name: "Post Processing", exact: true }).click();
  await page.getByRole("switch", { name: "Enable Upscale" }).check();
  await page.locator("#workspace-node-notice").getByText(/choose Model Upscaler/).waitFor();
  await page.locator("#post-file").setInputFiles({ name: "node-fixture.png", mimeType: "image/png", buffer: makePng(64, 64) });
  await page.locator("#post-source-image").waitFor();
  assert.equal(await page.locator("#generate").isDisabled(), true);
  await page.getByRole("radio", { name: "Model Upscaler" }).check();
  await page.locator("#workspace-node-notice").waitFor({ state: "hidden" });
  await page.locator("#generate:enabled").waitFor();
  await page.getByRole("radio", { name: "SeedVR2" }).check();
  await page.locator("#post-media-type").getByRole("radio", { name: "Video" }).check();
  await page.locator("#workspace-node-notice").getByText(/choose NVIDIA RTX VSR/).waitFor();
  await page.getByRole("radio", { name: "NVIDIA RTX VSR" }).check();
  await page.locator("#workspace-node-notice").waitFor({ state: "hidden" });
  await page.locator("#post-media-type").getByRole("radio", { name: "Image" }).check();
  await page.locator("#workspace-node-notice").getByText(/choose Model Upscaler/).waitFor();
  await page.getByRole("switch", { name: "Enable Upscale" }).uncheck();
  await page.getByRole("switch", { name: "Enable Image Processing" }).check();
  await page.locator("#generate:enabled").waitFor();
  assert.equal(await cover.isVisible(), false);

  await page.getByRole("link", { name: "Video Generation", exact: true }).click();
  const notice = page.locator("#workspace-node-notice");
  await notice.getByText(/Optional nodes for Low VRAM/).waitFor();
  await page.getByRole("tab", { name: "Input", exact: true }).click();
  await page.locator("#video-mode").getByRole("radio", { name: "Text", exact: true }).check();
  await page.getByRole("tab", { name: "Settings", exact: true }).click();
  const lowVram = page.getByRole("checkbox", { name: "Low VRAM" });
  assert.equal(await lowVram.isChecked(), false);
  await page.locator("#generate:enabled").waitFor();
  await lowVram.check();
  await notice.getByText(/Low VRAM needs KJNodes/).waitFor();
  assert.equal(await page.locator("#generate").isDisabled(), true);
  await notice.getByRole("button", { name: "Set up KJNodes" }).click();
  const lowVramPacks = recovery.getByRole("list", { name: "ComfyUI nodes" });
  await lowVramPacks.getByText("KJNodes", { exact: true }).waitFor();
  assert.equal(await lowVramPacks.getByText("YANC LM Studio", { exact: true }).count(), 0);
  assert.equal(await recovery.getByRole("button", { name: "Install nodes", exact: true }).isVisible(), true);
  await page.keyboard.press("Escape");
  await recovery.waitFor({ state: "hidden" });
  await lowVram.uncheck();
  await page.locator("#generate:enabled").waitFor();
  assert.equal(await cover.isVisible(), false);
  assert.deepEqual(errors, []);
  console.log("ComfyUI node setup checks passed: selected dependencies, explicit install, restart/recheck, node-only recovery, Upscale and Low VRAM.");
} finally {
  await browser?.close();
  const closed = once(app, "close");
  app.close();
  app.closeAllConnections();
  await closed;
  for (const socket of mock.sockets) socket.destroy();
  await new Promise((resolve) => mock.server.close(resolve));
  await fixture.cleanup();
}
